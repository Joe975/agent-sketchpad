import { Marked } from 'marked';

const escapeHtml = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Markdown from project files and plans: no raw HTML, links or remote images. */
export const markdown = new Marked({
  renderer: {
    html: ({ text }) => escapeHtml(text),
    link({ tokens }) { return this.parser.parseInline(tokens); },
    image: ({ text }) => escapeHtml(text),
  },
});
