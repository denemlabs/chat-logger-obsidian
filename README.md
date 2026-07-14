# Chat Logger for Obsidian

A Chrome extension + local server that captures your Claude.ai and ChatGPT conversations in real-time and writes them as structured Markdown notes into your Obsidian vault.

## Why?

If you use Claude and ChatGPT as part of your daily workflow, your conversation history contains valuable context: decisions, ideas, action items, and technical discussions. This tool automatically logs everything into Obsidian so you can:

- **Search and reference** past conversations alongside your other notes
- **Extract action items** and todos from AI conversations
- **Build a knowledge base** that includes your AI interactions
- **Analyze patterns** in how you use AI tools over time
- **Sync to mobile** via Obsidian's iCloud/Git sync

No manual exports needed. Just chat normally and everything is captured.

## How it works

```
claude.ai / chatgpt.com
        │
        ▼
Chrome Extension (content.js + background.js)
  ├─ DOM observer: captures messages as they appear
  └─ API scanner: fetches full conversation lists every 5 min
        │
        ▼
Local Server (server.py, localhost:27184)
  ├─ Deduplicates by message ID
  └─ Writes Markdown notes to your vault
        │
        ▼
Obsidian Vault
  ├── Notes/Claude/      ← Claude.ai conversations
  └── Notes/ChatGPT/     ← ChatGPT conversations
```

## Features

- **Real-time capture**: Messages are logged as you chat, no manual action needed
- **Full conversation content**: Both your messages and AI responses are captured
- **Automatic conversation discovery**: Scans your conversation list every 5 minutes and fetches any you haven't opened (catches conversations started on other devices)
- **Deduplication**: Messages are tracked by ID — safe to re-scan without duplicates
- **Structured Markdown output**: Frontmatter, tags, timestamps, and conversation metadata
- **Two capture modes**:
  - **DOM observer**: Watches the page for new messages as they load
  - **API scanner**: Uses Claude.ai and ChatGPT's internal APIs to fetch conversation lists and full content
- **Works with Obsidian sync**: Notes are written to your vault folder, so iCloud/Git sync picks them up automatically

## Installation

### 1. Install the local server

```bash
# Clone this repo
git clone https://github.com/denemlabs/chat-logger-obsidian.git
cd chat-logger-obsidian/server

# Run the server (Python 3.9+, no dependencies needed)
python3 server.py --vault "/path/to/your/Obsidian Vault"

# Or use the default vault path (~/Documents/Obsidian Vault)
python3 server.py
```

The server runs on `http://localhost:27184`. You can change the port with `--port`.

### 2. Load the Chrome extension

1. Open Chrome and go to `chrome://extensions`
2. Enable **Developer mode** (toggle in the top right)
3. Click **Load unpacked**
4. Select the `extension/` folder from this repo
5. The extension icon should appear in your toolbar

### 3. Start chatting

Open [claude.ai](https://claude.ai) or [chatgpt.com](https://chatgpt.com) in Chrome and start a conversation. The extension will automatically capture messages and send them to the local server, which writes them to your Obsidian vault.

Click the extension icon to check the connection status and see how many conversations have been logged.

## Output format

Each conversation is saved as a Markdown note:

```markdown
---
type: claude-conversation
title: My conversation about X
url: https://claude.ai/chat/abc-123
conversation_id: abc-123
date: 2026-07-13
updated: 2026-07-13 17:38
tags: [claude, conversation, live-capture]
---

# My conversation about X

_Captured in real-time via Chat Logger extension - 2026-07-13 17:38_

URL: https://claude.ai/chat/abc-123

## Human
_(2026-07-13T22:38:37)_

Can you help me with...

## Assistant
_(2026-07-13T22:38:37)_

Of course! Here's what I suggest...

---
#claude #conversation #live-capture
```

## Run the server automatically (macOS)

Create a LaunchAgent to start the server on login:

```bash
cat > ~/Library/LaunchAgents/com.chat-logger.server.plist << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.chat-logger.server</string>
    <key>ProgramArguments</key>
    <array>
        <string>/usr/bin/python3</string>
        <string>/path/to/chat-logger-obsidian/server/server.py</string>
        <string>--vault</string>
        <string>/path/to/your/Obsidian Vault</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>/tmp/chat-logger.log</string>
    <key>StandardErrorPath</key>
    <string>/tmp/chat-logger.err</string>
</dict>
</plist>
EOF

launchctl load ~/Library/LaunchAgents/com.chat-logger.server.plist
```

## Configuration

### Extension

The extension works out of the box. To change the server URL, edit `SERVER_URL` in both `content.js` and `background.js`.

### Server

```
python3 server.py --help
```

```
usage: server.py [-h] [--vault VAULT] [--port PORT]

Chat Logger server for Obsidian

options:
  --vault VAULT   Path to your Obsidian vault (default: ~/Documents/Obsidian Vault)
  --port PORT     Port to listen on (default: 27184)
```

## Privacy

- **100% local**: The server runs on your machine. No data is sent to any external service.
- **No analytics**: The extension only communicates with `localhost:27184` and the chat sites you're already using.
- **Your data stays in your vault**: Conversation notes are written directly to your Obsidian vault folder.

## Limitations

- Only works in Chrome (not Safari/Firefox yet)
- The API scanner requires you to have a Claude.ai or ChatGPT tab open in Chrome (for cookie authentication)
- Conversations started on mobile are captured when you next open Chrome on desktop (the scanner fetches them via the API)
- If the local server is not running, the extension will retry but messages may be lost during that time

## Contributing

PRs welcome. Areas that could use help:

- Firefox support (Manifest V2/V3 adapter)
- Safari support (requires Xcode packaging)
- Better message parsing for edge cases
- Support for other AI chat interfaces (Gemini, Perplexity, etc.)

## License

MIT
