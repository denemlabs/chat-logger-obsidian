// Chat Logger - Background Service Worker
// 1. Periodically scans conversation lists via site APIs
// 2. Fetches full content for conversations not yet seen
// 3. Sends to local server

const SERVER_URL = "http://localhost:27184/conversation";
const SCAN_INTERVAL_MS = 5 * 60 * 1000; // scan every 5 minutes
const MAX_CONVERSATIONS_PER_SCAN = 20;

// === State ===
let knownConversationIds = new Set();
let orgId = null; // Claude needs org ID

// Load known IDs from storage
chrome.storage.local.get("knownConversationIds", (data) => {
  if (data.knownConversationIds) {
    knownConversationIds = new Set(data.knownConversationIds);
  }
});

function saveKnownIds() {
  chrome.storage.local.set({
    knownConversationIds: Array.from(knownConversationIds).slice(-500)
  });
}

// === Get active tab URL to determine which site to scan ===
async function getActiveSiteTab() {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs.length === 0) {
        // Check if any tab matches
        chrome.tabs.query({}, (allTabs) => {
          const claudeTab = allTabs.find(t => t.url && t.url.includes("claude.ai"));
          const chatgptTab = allTabs.find(t => t.url && t.url.includes("chatgpt.com"));
          if (claudeTab) resolve({ site: "claude", tab: claudeTab });
          else if (chatgptTab) resolve({ site: "chatgpt", tab: chatgptTab });
          else resolve(null);
        });
        return;
      }
      const tab = tabs[0];
      if (tab.url && tab.url.includes("claude.ai")) {
        resolve({ site: "claude", tab });
      } else if (tab.url && tab.url.includes("chatgpt.com")) {
        resolve({ site: "chatgpt", tab });
      } else {
        // Check all tabs
        chrome.tabs.query({}, (allTabs) => {
          const claudeTab = allTabs.find(t => t.url && t.url.includes("claude.ai"));
          const chatgptTab = allTabs.find(t => t.url && t.url.includes("chatgpt.com"));
          if (claudeTab) resolve({ site: "claude", tab: claudeTab });
          else if (chatgptTab) resolve({ site: "chatgpt", tab: chatgptTab });
          else resolve(null);
        });
      }
    });
  });
}

// === Claude.ai API ===
async function scanClaude() {
  try {
    // Get org ID if we don't have it
    if (!orgId) {
      const orgResponse = await fetch("https://claude.ai/api/organizations", {
        credentials: "include"
      });
      if (!orgResponse.ok) {
        console.warn("[ChatLogger] Failed to get Claude org ID:", orgResponse.status);
        return;
      }
      const orgData = await orgResponse.json();
      if (orgData && orgData.length > 0) {
        orgId = orgData[0].uuid;
      }
    }

    if (!orgId) return;

    // Fetch conversation list
    const listResponse = await fetch(
      `https://claude.ai/api/organizations/${orgId}/conversations?recent=true`,
      { credentials: "include" }
    );
    if (!listResponse.ok) {
      console.warn("[ChatLogger] Failed to fetch Claude conversations:", listResponse.status);
      return;
    }
    const conversations = await listResponse.json();
    if (!conversations || !Array.isArray(conversations)) return;

    // Filter unseen
    const unseen = conversations.filter(c => !knownConversationIds.has(c.uuid)).slice(0, MAX_CONVERSATIONS_PER_SCAN);
    console.log(`[ChatLogger] Claude: ${conversations.length} total, ${unseen.length} new`);

    // Fetch full content for each unseen conversation
    for (const conv of unseen) {
      try {
        const detailResponse = await fetch(
          `https://claude.ai/api/organizations/${orgId}/conversations/${conv.uuid}`,
          { credentials: "include" }
        );
        if (!detailResponse.ok) continue;
        const detail = await detailResponse.json();

        // Extract messages from the conversation
        const messages = extractClaudeMessages(detail);
        if (messages.length === 0) continue;

        const conversationData = {
          site: "claude",
          title: conv.name || detail.name || "Untitled",
          url: `https://claude.ai/chat/${conv.uuid}`,
          conversationId: conv.uuid,
          messages: messages,
          timestamp: new Date().toISOString()
        };

        await sendToServer(conversationData);
        knownConversationIds.add(conv.uuid);
      } catch (e) {
        console.warn(`[ChatLogger] Failed to fetch Claude conversation ${conv.uuid}:`, e);
      }
      // Small delay to avoid rate limiting
      await new Promise(r => setTimeout(r, 500));
    }
    saveKnownIds();
  } catch (e) {
    console.warn("[ChatLogger] Claude scan error:", e);
  }
}

function extractClaudeMessages(detail) {
  const messages = [];
  // Claude API returns a "chat_messages" array or a "messages" array
  const rawMessages = detail.chat_messages || detail.messages || [];
  for (const msg of rawMessages) {
    const sender = msg.sender || msg.role || "";
    const text = msg.text || msg.content || "";
    if (text && text.trim().length > 0) {
      messages.push({
        role: sender === "human" || sender === "user" ? "user" : "assistant",
        text: text,
        id: msg.uuid || msg.id || text.slice(0, 50),
        timestamp: msg.created_at || msg.created_at || ""
      });
    }
  }
  return messages;
}

// === ChatGPT API ===
async function scanChatGPT() {
  try {
    // Fetch conversation list
    const listResponse = await fetch(
      "https://chatgpt.com/backend-api/conversations?offset=0&limit=28&order=updated",
      { credentials: "include" }
    );
    if (!listResponse.ok) {
      console.warn("[ChatLogger] Failed to fetch ChatGPT conversations:", listResponse.status);
      return;
    }
    const listData = await listResponse.json();
    const conversations = listData.items || listData || [];
    if (!Array.isArray(conversations)) return;

    // Filter unseen
    const unseen = conversations.filter(c => !knownConversationIds.has(c.id)).slice(0, MAX_CONVERSATIONS_PER_SCAN);
    console.log(`[ChatLogger] ChatGPT: ${conversations.length} total, ${unseen.length} new`);

    // Fetch full content for each
    for (const conv of unseen) {
      try {
        const detailResponse = await fetch(
          `https://chatgpt.com/backend-api/conversation/${conv.id}`,
          { credentials: "include" }
        );
        if (!detailResponse.ok) continue;
        const detail = await detailResponse.json();

        const messages = extractChatGPTMessages(detail);
        if (messages.length === 0) continue;

        const conversationData = {
          site: "chatgpt",
          title: conv.title || "Untitled",
          url: `https://chatgpt.com/c/${conv.id}`,
          conversationId: conv.id,
          messages: messages,
          timestamp: new Date().toISOString()
        };

        await sendToServer(conversationData);
        knownConversationIds.add(conv.id);
      } catch (e) {
        console.warn(`[ChatLogger] Failed to fetch ChatGPT conversation ${conv.id}:`, e);
      }
      await new Promise(r => setTimeout(r, 500));
    }
    saveKnownIds();
  } catch (e) {
    console.warn("[ChatLogger] ChatGPT scan error:", e);
  }
}

function extractChatGPTMessages(detail) {
  const messages = [];
  const mapping = detail.mapping || {};
  
  // Walk the tree to find messages in order
  // Find root node
  let rootId = null;
  for (const [id, node] of Object.entries(mapping)) {
    if (!node.parent) {
      rootId = id;
      break;
    }
  }

  if (!rootId) {
    // Fallback: just iterate
    for (const [id, node] of Object.entries(mapping)) {
      const msg = node.message;
      if (msg && msg.author && msg.author.role) {
        const role = msg.author.role;
        if (role === "user" || role === "assistant") {
          const content = msg.content;
          let text = "";
          if (content && content.parts) {
            text = content.parts.join("\n");
          } else if (content && content.text) {
            text = content.text;
          }
          if (text && text.trim()) {
            messages.push({
              role: role,
              text: text,
              id: msg.id || id,
              timestamp: msg.create_time ? new Date(msg.create_time * 1000).toISOString() : ""
            });
          }
        }
      }
    }
    return messages;
  }

  // Walk the tree in order
  const visited = new Set();
  function walk(nodeId) {
    if (visited.has(nodeId)) return;
    visited.add(nodeId);
    const node = mapping[nodeId];
    if (!node) return;
    const msg = node.message;
    if (msg && msg.author && msg.author.role) {
      const role = msg.author.role;
      if (role === "user" || role === "assistant") {
        const content = msg.content;
        let text = "";
        if (content && content.parts) {
          text = content.parts.join("\n");
        } else if (content && content.text) {
          text = content.text;
        }
        if (text && text.trim()) {
          messages.push({
            role: role,
            text: text,
            id: msg.id || nodeId,
            timestamp: msg.create_time ? new Date(msg.create_time * 1000).toISOString() : ""
          });
        }
      }
    }
    for (const childId of (node.children || [])) {
      walk(childId);
    }
  }
  walk(rootId);
  return messages;
}

// === Send to server ===
async function sendToServer(conversation) {
  try {
    const response = await fetch(SERVER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(conversation)
    });
    if (response.ok) {
      console.log(`[ChatLogger] Sent: ${conversation.title} (${conversation.messages.length} msgs)`);
    } else {
      console.warn(`[ChatLogger] Server error: ${response.status}`);
    }
  } catch (e) {
    console.warn(`[ChatLogger] Failed to send: ${e.message}`);
  }
}

// === Main scan loop ===
async function scanAll() {
  const siteInfo = await getActiveSiteTab();
  if (!siteInfo) {
    console.log("[ChatLogger] No claude.ai or chatgpt.com tab open, skipping scan");
    return;
  }

  if (siteInfo.site === "claude") {
    await scanClaude();
  } else {
    await scanChatGPT();
  }
}

// Run scan on startup
scanAll();

// Run periodically
chrome.alarms.create("scan", { periodInMinutes: 5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "scan") {
    scanAll();
  }
});

// Also scan when a relevant tab is activated
chrome.tabs.onActivated.addListener((activeInfo) => {
  chrome.tabs.get(activeInfo.tabId, (tab) => {
    if (tab.url && (tab.url.includes("claude.ai") || tab.url.includes("chatgpt.com"))) {
      setTimeout(scanAll, 2000);
    }
  });
});

chrome.runtime.onInstalled.addListener(() => {
  console.log("[ChatLogger] Extension installed, starting scanner");
  scanAll();
});
