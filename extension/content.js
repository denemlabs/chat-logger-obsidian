// Chat Logger - Content Script
// Observes DOM on claude.ai and chatgpt.com, captures messages, sends to local server

const SERVER_URL = "http://localhost:27184/conversation";
const SITE = window.location.hostname.includes("claude.ai") ? "claude" : "chatgpt";

let sentMessageIds = new Set();
let currentConversation = {
  title: "",
  url: window.location.href,
  messages: [],
  site: SITE,
  conversationId: ""
};
let debounceTimer = null;

// Load sent IDs from storage to avoid duplicates across page reloads
chrome.storage.local.get("sentIds", (data) => {
  if (data.sentIds) {
    sentMessageIds = new Set(data.sentIds.slice(-500));
  }
});

function saveSentId(id) {
  sentMessageIds.add(id);
  chrome.storage.local.set({ sentIds: Array.from(sentMessageIds).slice(-500) });
}

// === Selectors for each site ===
function getSelectors() {
  if (SITE === "claude") {
    return {
      // Claude.ai message containers
      userMessage: '[data-testid="user-message"], .font-user-message, [class*="human"]',
      assistantMessage: '[data-testid="assistant-message"], .font-claude-message, [class*="assistant"]',
      messageContainer: '[class*="message"], [data-testid*="message"]',
      conversationTitle: 'h1, [class*="title"]',
      // Claude stores messages in specific prose containers
      proseContent: '[class*="prose"], .markdown'
    };
  } else {
    return {
      // ChatGPT message containers
      userMessage: '[data-message-author-role="user"], [class*="user-message"]',
      assistantMessage: '[data-message-author-role="assistant"], [class*="assistant-message"]',
      messageContainer: '[class*="message"], [data-testid*="message"]',
      conversationTitle: 'h1, [class*="title"]',
      proseContent: '.markdown'
    };
  }
}

const SELECTORS = getSelectors();

// === Extract text from a message element ===
function extractMessageText(el) {
  // Try to find the prose/markdown content
  const prose = el.querySelector(SELECTORS.proseContent) || el;
  // Get text content, preserving paragraph breaks
  const text = prose.innerText || prose.textContent || "";
  return text.trim();
}

// === Detect message role ===
function detectRole(el) {
  const cls = el.className || "";
  const testId = el.getAttribute("data-testid") || "";
  const authorRole = el.getAttribute("data-message-author-role") || "";

  if (authorRole === "user") return "user";
  if (authorRole === "assistant") return "assistant";

  if (testId.includes("user") || cls.includes("user") || cls.includes("human")) return "user";
  if (testId.includes("assistant") || cls.includes("assistant") || cls.includes("claude")) return "assistant";

  // Fallback: check if it's the first or last child
  return null;
}

// === Find all messages on the page ===
function findMessages() {
  const messages = [];
  try {
    // Strategy 1: Use role-specific selectors
    const userEls = document.querySelectorAll(SELECTORS.userMessage);
    const assistantEls = document.querySelectorAll(SELECTORS.assistantMessage);

    if (userEls.length > 0 || assistantEls.length > 0) {
      // Combine and sort by DOM position
      const allEls = [
        ...Array.from(userEls).map(el => ({ el, role: "user" })),
        ...Array.from(assistantEls).map(el => ({ el, role: "assistant" }))
      ];
      allEls.sort((a, b) => {
        if (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
        return 1;
      });

      for (const { el, role } of allEls) {
        const text = extractMessageText(el);
        if (text && text.length > 0) {
          const id = el.getAttribute("data-id") || el.id || text.slice(0, 50);
          messages.push({ role, text, id, element: el });
        }
      }
    }

    // Strategy 2: Generic message containers with role detection
    if (messages.length === 0) {
      const containers = document.querySelectorAll(SELECTORS.messageContainer);
      for (const el of containers) {
        const role = detectRole(el);
        if (role) {
          const text = extractMessageText(el);
          if (text && text.length > 2) {
            const id = el.getAttribute("data-id") || el.id || text.slice(0, 50);
            messages.push({ role, text, id, element: el });
          }
        }
      }
    }
  } catch (e) {
    console.warn("[ChatLogger] findMessages error:", e.message);
  }
  return messages;
}

// === Get conversation title ===
function getConversationTitle() {
  // Try multiple selectors
  const titleEl = document.querySelector("h1") || document.querySelector('[class*="title"]');
  if (titleEl) {
    return titleEl.innerText.trim().slice(0, 100);
  }
  // Fallback: first user message
  const firstUser = currentConversation.messages.find(m => m.role === "user");
  if (firstUser) {
    return firstUser.text.slice(0, 60);
  }
  return "Untitled";
}

// === Get conversation ID from URL ===
function getConversationId() {
  const url = window.location.href;
  if (SITE === "claude") {
    // claude.ai/chat/<uuid>
    const match = url.match(/\/chat\/([a-f0-9-]+)/);
    return match ? match[1] : "";
  } else {
    // chatgpt.com/c/<uuid> or chatgpt.com/g/<uuid>
    const match = url.match(/\/(?:c|g)\/([a-zA-Z0-9-]+)/);
    return match ? match[1] : "";
  }
}

// === Check for new messages and send ===
function checkForNewMessages() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    const foundMessages = findMessages();
    let hasNew = false;

    for (const msg of foundMessages) {
      if (!sentMessageIds.has(msg.id)) {
        hasNew = true;
        currentConversation.messages.push({
          role: msg.role,
          text: msg.text,
          id: msg.id,
          timestamp: new Date().toISOString()
        });
        saveSentId(msg.id);
      }
    }

    if (hasNew) {
      currentConversation.title = getConversationTitle();
      currentConversation.conversationId = getConversationId();
      currentConversation.url = window.location.href;
      currentConversation.timestamp = new Date().toISOString();
      sendToServer(currentConversation);
    }
  }, 1500);
}

// === Send conversation to local server ===
function sendToServer(conversation) {
  fetch(SERVER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(conversation)
  })
  .then(r => {
    if (r.ok) {
      console.log("[ChatLogger] Sent conversation:", conversation.title, `(${conversation.messages.length} msgs)`);
    } else {
      console.warn("[ChatLogger] Server error:", r.status);
    }
  })
  .catch(e => {
    console.warn("[ChatLogger] Failed to send:", e.message);
  });
}

// === MutationObserver: watch for DOM changes ===
const observer = new MutationObserver((mutations) => {
  let shouldCheck = false;
  try {
    for (const mutation of mutations) {
      if (mutation.addedNodes.length > 0) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE && node.matches) {
            // Check if the added node contains message-like content
            if (
              node.matches(SELECTORS.messageContainer) ||
              node.matches(SELECTORS.userMessage) ||
              node.matches(SELECTORS.assistantMessage) ||
              node.querySelector(SELECTORS.userMessage) ||
              node.querySelector(SELECTORS.assistantMessage)
            ) {
              shouldCheck = true;
              break;
            }
          }
        }
      }
      if (shouldCheck) break;
    }
  } catch (e) {
    // DOM might have changed during iteration, ignore
  }
  if (shouldCheck) {
    checkForNewMessages();
  }
});

// Start observing
observer.observe(document.body, {
  childList: true,
  subtree: true
});

// Also check on URL changes (SPA navigation)
let lastUrl = window.location.href;
const urlObserver = new MutationObserver(() => {
  if (window.location.href !== lastUrl) {
    lastUrl = window.location.href;
    // Reset conversation for new URL
    currentConversation = {
      title: "",
      url: window.location.href,
      messages: [],
      site: SITE,
      conversationId: ""
    };
    // Wait for new page to load
    setTimeout(checkForNewMessages, 3000);
  }
});
urlObserver.observe(document.querySelector("title") || document.head, {
  childList: true,
  subtree: true
});

// Initial check after page load
setTimeout(checkForNewMessages, 3000);

// Periodic check every 10 seconds (fallback)
setInterval(checkForNewMessages, 10000);

console.log("[ChatLogger] Loaded for", SITE);
