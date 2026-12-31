# 🌙 Kaguya Writer

Kaguya Writer is an AI writing assistant for Chrome. Right-click selected text to rewrite it, or open the side panel to summarize a page, ask questions, and attach images.

<p align="center">
  <img src="docs/images/page-actions.png" width="32%" alt="Kaguya Writer with an attached webpage and actions to summarize it or suggest questions">
  <img src="docs/images/chat.png" width="32%" alt="Sample conversation about wetlands with a map image attached to a follow-up draft">
  <img src="docs/images/shoin.png" width="32%" alt="Shoin showing custom writing actions and tag filters">
</p>

## Features

- **Rewrite** - Improve clarity and grammar, use a professional tone, or choose a shorter or longer rewrite.
- **Create** - Summarize, explain, or extract action items from selected text or a page.
- **Page chat** - Summarize the attached page or request four questions and click one to ask it.
- **Research** - Attach multiple open tabs, PDFs and saved quotes. Compare sources and inspect the passages behind numbered citations.
- **Conversation history** - Search every message, pin or rename chats and export them to Markdown.
- **Quote notebook** - Save selections with their sources, organize them with notes and tags, and attach them to chat.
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

Select the clock beside **New chat** and choose **Chats**. Search titles and visible messages, including conversations from earlier releases. Select a matching snippet to jump to the first matching message. Search excludes hidden instructions and attachment contents.

- Use **•••** to pin, rename or export a chat. Pinned chats appear first. Markdown exports include visible messages, attachment names and attached quotes with their sources. Images, PDFs and page snapshots are omitted.
- Select the bookmark beneath one of your prompts to open **Save as scroll**. Edit the template, give it a name and choose **Craft Scroll**. Use `{{text}}` where the selected text should go.
- The trash icon deletes a chat. **Delete all** clears every conversation, including pinned chats and chats outside the search. Saved quotes are separate.

### Appearance

Open **Settings → Appearance** and choose a gradient preset or click either swatch to edit the left and right colors independently. Preview the blend with RGB sliders or a hex code. For a single tint, set both sides to the same color. Choose **Apply** to save or press Escape to cancel. The glass background, buttons, chat bubbles and right-click notifications follow your choice. **Reset** restores the original blue and violet theme. Both colors are saved locally and included in backups. Restoring a backup keeps any color preference already set on this device.

### Local backup and restore

In **Settings → Local backup**, choose **Export backup** to download an unencrypted JSON file with saved chats, sent attachments, quotes, Shoin scrolls, provider profiles and the rewrite preview preference.

**Include API keys** is off by default and resets after export. Enable it and confirm to save provider keys in plain text. Anyone with that file can use those keys. Even with keys excluded, URLs, chats, prompts and attachments may contain sensitive information.

Choose **Restore backup**, select a trusted file and confirm the counts. Existing chats, quotes, customized scrolls and saved keys take priority. Conflicting provider profiles are added separately. New profiles imported without keys may need a key before use. Backups are unavailable in incognito windows.

### Quote notebook

Select text on a webpage and right-click → **Kaguya Writer → Save quote**. Under **History → Quotes**, search the text, page title, URL, notes or tags. Select the title to reopen the source. **Export all .md** downloads the entire notebook, including notes and tags.

Choose **Attach to chat** or use the paperclip → **Saved quotes…**. Sending the message shares selected quote text, page title and source URL with your chosen provider. Notes and tags stay local. Deleting a notebook entry does not remove copies already attached to chats. Incognito windows skip both history and notebook storage.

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

Opening the side panel or starting a new chat attaches a snapshot of the active webpage. Choose **Summarize this page** for an immediate summary or **Suggest questions…** to request four questions. Click a question to send it immediately with the page. Your draft stays in the composer. These actions appear when the page is the only text source.

Switching tabs keeps the current snapshot. Use **New chat** to start with the new page, or choose **Current page** from the attachment menu to add it to the same conversation.

### Research across sources

1. Select the paperclip → **Attach tabs…**. Search accessible webpages in the current window, check the ones you want and select **Attach**. Tabs marked **Sleeping** wake when selected for attachment. Discarded pages reload in the background. Frozen tabs may briefly become active while Kaguya reads them. Remove any unwanted sources from the composer, including the automatically attached page.
2. Add text-based PDFs or saved quotes if needed. In a new chat with two or more text sources, choose **Compare** or **Summarize**. Both actions leave your draft and images in the composer. You can also type a specific question, such as “Which plans include a cancellation fee?”
3. For one source, select the title below the answer to inspect the passages. For multiple sources, select a numbered citation. PDF excerpts show page numbers. Web links try to highlight the passage on the live page, which may have changed. **Sources sent** lists the supplied material even when the model omits citations. A citation identifies a source but does not verify the claim.
4. Ask follow-up questions to select different passages from the same snapshots. Reopening a chat preserves earlier answers and their original excerpts. Markdown exports include source titles, URLs and PDF page numbers.

Kaguya matches keywords locally and samples passages across longer documents. It can miss information, especially in scanned PDFs without extractable text. Web snapshots contain up to 250,000 characters. Chat requests include up to 6,000 characters of excerpts per source, sharing an 18,000-character budget across sources in the conversation. Titles, URLs, page labels, chat messages and images are separate from that budget. No search service, embedding API or additional API key is required.

## API Setup

To reuse a saved configuration, click the **Clone profile** icon beside **Active Profile**. The copy becomes active with the same API URL, API key and model. Rename it, change the model and click **Save Profile**. Scrolls assigned to the original profile stay with it.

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

Use `{{text}}` for the selected text or page. Use `{{ask:Field name}}` to collect an answer each time you run a scroll. Choose a label that tells you what to enter.

| Example template | What you enter |
|---|---|
| `Translate {{text}} into {{ask:Target language}}.` | Japanese |
| `Write a {{ask:Tone}} reply to {{text}}. Include {{ask:Key points}}.` | A tone and a list of points |
| `Summarize {{text}} in {{ask:Word count}} words.` | 100 |

Reusing the same label asks once and inserts the answer everywhere it appears. You can paste multiple lines into a field. Answers become part of the prompt sent to the scroll's provider.

The built-in **Adjust length** scroll uses `{{ask:Length}}` with a **Shorter** or **Longer** dropdown. Other scrolls accept free text.

## Privacy

- Sent messages, completed or stopped replies, and sent attachments (including images, extracted PDF text and page snapshots) are saved in this browser profile using IndexedDB. Incognito windows skip history. Opening a saved chat makes no AI request. Sending a follow-up shares the conversation context with the currently selected provider.

- Opening the sidebar and switching profiles keep the page snapshot local. **Suggest questions…** sends the page heading or title, section headings, and up to 2,400 characters of text to the selected provider. **Summarize this page** sends the attached page as a chat message. Both actions can incur API charges. If the model reaches its token limit or returns only reasoning, question generation retries once with a larger token budget. Sending a chat message shares source names, available URLs and selected excerpts with your provider. The larger snapshots stay in local chat history. Opening the tab picker makes no AI request.
- If the browser supplies only an image URL, dropping it downloads the image without cookies. The image goes to your provider when you send the message.
- All API keys stored locally in Chrome
- Chat requests go to your selected AI provider.
- No analytics or tracking

## License

MIT
