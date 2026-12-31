# 🌙 Kaguya Writer

Kaguya Writer is an AI writing assistant for Chrome. Right-click selected text to rewrite it, or open the side panel to summarize a page, ask questions, and attach images.

<p align="center">
  <img src="docs/images/page-actions.png" width="32%" alt="Kaguya Writer with an attached webpage and actions to summarize it or suggest questions">
  <img src="docs/images/chat.png" width="32%" alt="Sample conversation about wetlands with a map image attached to a follow-up draft">
  <img src="docs/images/shoin.png" width="32%" alt="Shoin showing custom writing actions and tag filters">
</p>

## Features

- **Rewrite** - Improve clarity and grammar, use a professional tone, or make text shorter.
- **Create** - Summarize, explain, or extract action items from selected text or a page.
- **Page chat** - Summarize the attached page or request four questions and click one to ask it.
- **Conversation history** - Search saved chats by title or preview and pick up where you left off.
- **Image attachments** - Drag an image from a webpage into the chat box, paste one, or choose a file.
- **Multiple Profiles** - Switch between different AI providers
- **Shoin (Scriptorium)** - Organize scrolls with tags, hide/unhide, edit existing scrolls

## Installation

1. Clone this repo
2. Open `chrome://extensions/` in Chrome
3. Enable **Developer mode** (toggle top-right)
4. Click **Load unpacked** → Select the folder
5. Click the Kaguya Writer extension icon to open the side panel
6. Go to **Settings** tab → Add your API endpoint URL and API key

## Usage

| Action | How |
|--------|-----|
| Rewrite text | Select text → Right-click → Choose rewrite action |
| Summarize page | Right-click anywhere (no selection needed) → Summarize |
| Attach an image | Drag an image from a webpage onto the chat box, or paste it. Images are limited to 20 MB each. |
| Chat about content | Select text → Explain/Summarize, then ask follow-ups in chat |

### Conversation history

Select the clock beside **New chat** to browse conversations, newest first. Search by title or latest message preview, then select a chat to reopen it. **New chat** starts a separate conversation. Use the trash icon to delete one chat or **Delete all** to clear the entire history, including chats outside the current search.

### Right-click actions

- **Create** sends the selected text and prompt to the side panel. The result stays in chat. The original text and clipboard remain unchanged.
- **Rewrite** replaces the selection in an editable field. On a read-only page, or if the original text has changed, it copies the result to the clipboard.
- **Custom instructions** on a selection follow the same rules as Rewrite and also show the result in chat. Whole-page actions stay in chat.

### Writing tools

Enable **Settings → Writing → Preview rewrites before applying** to see additions and deletions in the side panel. **Accept** applies the rewrite or copies it if the selection is unavailable. **Retry** makes another AI request. **Discard** or Escape leaves the text and clipboard unchanged. Preview is off by default and applies to Rewrite scrolls only.

| Default shortcut | Action |
|---|---|
| Alt+Shift+K | Choose a visible scroll for text selected in the main page |
| Alt+Shift+Y | Toggle Kaguya Writer |

Use Option on macOS. Check **Settings → Writing** for your assigned keys. If a shortcut conflicts with another extension or the OS, use **Customize shortcuts** to reassign it. For embedded editors in frames, use the right-click menu.

### Page-aware chat

Opening the side panel or starting a new chat attaches a snapshot of the active webpage. Choose **Summarize this page** for an immediate summary or **Suggest questions…** to request four questions. Click a question to send it immediately with the page. Your draft stays in the composer. Both actions use the most recently attached page. Removing the last page hides the actions.

Switching tabs keeps the current snapshot. Use **New chat** to start with the new page, or choose **Current page** from the attachment menu to add it to the same conversation.

## API Setup

Any OpenAI-compatible endpoint works:

| Provider | Example URL |
|----------|-------------|
| OpenAI | `https://api.openai.com/v1/chat/completions` |
| OpenRouter | `https://openrouter.ai/api/v1/chat/completions` |
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` |
| Local (Ollama) | `http://localhost:11434/v1/chat/completions` |

## Shoin (Custom Scrolls)

*Shoin (書院)* is Japanese for "scriptorium" — a place where scrolls are crafted and kept. The Shoin tab is your personal scroll workshop for managing custom actions.

Go to **Shoin** tab in the side panel to:
- **Craft new scrolls** - Enter a name and a template containing `{{text}}` to save without an AI request. Leave the name blank for AI naming. If the model runs out of tokens twice, Kaguya uses a short label from the template.
- **Organize with tags** - Tag scrolls and filter by tags
- **Hide/unhide** - Hide scrolls from context menu without deleting
- **Edit scrolls** - Modify existing scrolls, including defaults
- **Smart rewrite** - AI-assisted prompt optimization
- **AI profile for this scroll** - Choose a saved profile or use the active profile. The override applies only to running that scroll. Follow-ups use the chat profile. If a pinned profile is deleted, edit the scroll to choose a replacement.

### Template variables

Try `Translate {{text}} into {{language}}. {{ask}}`. When running the scroll, enter a target language and instructions such as “Keep product names unchanged.” Review the extra fields before sending. These values become part of the prompt.

| Variable | Value |
|---|---|
| `{{text}}` | Selected text or page content |
| `{{title}}`, `{{url}}` | Editable page title and address. Remove sensitive URL parameters before sending. |
| `{{language}}` | Target language you enter |
| `{{ask}}` | Instructions you enter each time |
| `{{clipboard}}` | Text you paste manually. Kaguya never reads your clipboard automatically. |

## Privacy

- Sent messages, completed or stopped replies, and sent attachments (including images, extracted PDF text and page snapshots) are saved in this browser profile using IndexedDB. Incognito windows skip history. Opening a saved chat makes no AI request. Sending a follow-up shares the conversation context with the currently selected provider.

- Opening the sidebar and switching profiles keep the page snapshot local. **Suggest questions…** sends the page heading or title, section headings, and up to 2,400 characters of text to the selected provider. **Summarize this page** sends the attached page as a chat message. Both actions can incur API charges. If the model reaches its token limit or returns only reasoning, question generation retries once with a larger token budget. Sending a chat message with a page attached shares its title, URL, and up to 5,000 characters of text with your provider. That snapshot stays in the chat history for follow-up questions.
- If the browser supplies only an image URL, dropping it downloads the image without cookies. The image goes to your provider when you send the message.
- All API keys stored locally in Chrome
- Chat requests go to your selected AI provider.
- No analytics or tracking

## License

MIT
