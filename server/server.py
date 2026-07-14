#!/usr/bin/env python3
"""Local server that receives conversation data from the Chat Logger extension.

Receives POST /conversation with JSON body and writes Obsidian notes.
Standalone: no external dependencies, pure stdlib.

Usage:
    python3 server.py                          # default: ~/Documents/Obsidian Vault
    python3 server.py --vault /path/to/vault   # custom vault path
    python3 server.py --port 27184             # custom port
"""

import argparse
import json
import os
import re
import time
from datetime import datetime
from http.server import HTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse

# === Defaults ===
DEFAULT_PORT = 27184
DEFAULT_VAULT = Path.home() / "Documents" / "Obsidian Vault"
STATE_DIR = Path.home() / ".chat-logger"
STATE_FILE = STATE_DIR / "state.json"
LOG_FILE = STATE_DIR / "server.log"

# === Stats ===
stats = {"conversations_logged": 0, "messages_logged": 0}


def _slug(s: str) -> str:
    s = re.sub(r"[^A-Za-z0-9._-]+", "-", s).strip("-")
    return s or "untitled"


def _load_state() -> dict:
    if STATE_FILE.exists():
        with STATE_FILE.open("r") as f:
            return json.load(f)
    return {"seen_messages": []}


def _save_state(state: dict) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    saveable = dict(state)
    if isinstance(saveable.get("seen_messages"), list):
        saveable["seen_messages"] = saveable["seen_messages"][-2000:]
    with STATE_FILE.open("w") as f:
        json.dump(saveable, f, indent=2)


def write_conversation_note(vault: Path, data: dict) -> Path:
    """Write or update a conversation note in the vault."""
    site = data.get("site", "unknown")
    title = (data.get("title", "Untitled") or "Untitled")[:80]
    conv_id = data.get("conversationId", "")
    url = data.get("url", "")
    messages = data.get("messages", [])
    timestamp = data.get("timestamp", datetime.now().isoformat())

    # Determine output directory
    if site == "claude":
        notes_dir = vault / "Notes" / "Claude"
    elif site == "chatgpt":
        notes_dir = vault / "Notes" / "ChatGPT"
    else:
        notes_dir = vault / "Notes" / site.capitalize()
    notes_dir.mkdir(parents=True, exist_ok=True)

    # Filename
    safe_title = _slug(title)[:60]
    safe_id = conv_id[:8] if conv_id else str(int(time.time()))
    filename = f"{safe_title}-{safe_id}.md"
    note_path = notes_dir / filename

    # Build the note
    date_str = timestamp[:10] if timestamp else datetime.now().strftime("%Y-%m-%d")
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M")

    parts = [
        "---",
        f"type: {site}-conversation",
        f"title: {title}",
        f"url: {url}",
        f"conversation_id: {conv_id}",
        f"date: {date_str}",
        f"updated: {now_str}",
        f"tags: [{site}, conversation, live-capture]",
        "---",
        "",
        f"# {title}",
        "",
        f"_Captured in real-time via Chat Logger extension - {now_str}_",
        "",
        f"URL: {url}",
        "",
    ]

    for msg in messages:
        role = msg.get("role", "unknown")
        text = msg.get("text", "")
        ts = msg.get("timestamp", "")
        role_label = "Human" if role == "user" else "Assistant"
        parts.append(f"## {role_label}")
        if ts:
            parts.append(f"_({ts[:19]})_")
        parts.append("")
        parts.append(text)
        parts.append("")

    parts.append("---")
    parts.append(f"#{site} #conversation #live-capture")
    parts.append("")

    note_path.write_text("\n".join(parts), encoding="utf-8")
    return note_path


class Handler(BaseHTTPRequestHandler):
    vault = None

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            response = {
                "status": "ok",
                "conversations_logged": stats["conversations_logged"],
                "messages_logged": stats["messages_logged"],
            }
            self.wfile.write(json.dumps(response).encode())
        else:
            self.send_response(404)
            self.end_headers()

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path == "/conversation":
            content_length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(content_length)

            self.send_header("Access-Control-Allow-Origin", "*")

            try:
                data = json.loads(body)
            except json.JSONDecodeError:
                self.send_response(400)
                self.end_headers()
                return

            conv_id = data.get("conversationId", "")
            site = data.get("site", "unknown")
            messages = data.get("messages", [])

            if not messages:
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"status":"no_messages"}')
                return

            # Deduplicate by message ID
            state = _load_state()
            seen_msgs = set(state.get("seen_messages", []))
            new_messages = [m for m in messages if m.get("id") not in seen_msgs]

            if not new_messages:
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"status":"no_new_messages"}')
                return

            # Update state
            for m in new_messages:
                seen_msgs.add(m.get("id"))
            state["seen_messages"] = list(seen_msgs)
            _save_state(state)

            # Write note (full rewrite with all messages)
            data["messages"] = messages
            note_path = write_conversation_note(self.vault, data)

            stats["conversations_logged"] += 1
            stats["messages_logged"] += len(new_messages)

            # Log
            LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
            with LOG_FILE.open("a") as f:
                f.write(f"[{datetime.now().isoformat()}] {site}/{conv_id}: {len(new_messages)} new msgs -> {note_path.name}\n")

            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({
                "status": "ok",
                "new_messages": len(new_messages),
                "note": note_path.name
            }).encode())
        else:
            self.send_response(404)
            self.end_headers()

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def log_message(self, format, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description="Chat Logger server for Obsidian")
    parser.add_argument("--vault", default=str(DEFAULT_VAULT),
                        help=f"Path to your Obsidian vault (default: {DEFAULT_VAULT})")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT,
                        help=f"Port to listen on (default: {DEFAULT_PORT})")
    args = parser.parse_args()

    vault = Path(args.vault).expanduser().resolve()
    if not vault.exists():
        print(f"WARNING: Vault path does not exist: {vault}")
        print("The server will create subdirectories when conversations arrive.")

    Handler.vault = vault
    server = HTTPServer(("127.0.0.1", args.port), Handler)
    print(f"Chat Logger server running on http://127.0.0.1:{args.port}")
    print(f"Vault: {vault}")
    print(f"State: {STATE_FILE}")
    print(f"Waiting for extension data...")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
        server.shutdown()


if __name__ == "__main__":
    main()
