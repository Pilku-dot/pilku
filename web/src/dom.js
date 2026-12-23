// Small helpers for drawing. No library here, so light pages stay light.
export const $ = (id) => document.getElementById(id);
export const problem = ({ message }) => (/fetch|timeout|network error|account not found|retry later|undefined or null/i.test(message) ? "The test network didn’t answer. It may be busy. Try again in a minute." : message);

export function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

export const soft = (text) => element("p", { className: "soft" }, text);

/** A website's address as a link, or null. People often leave out the https://. */
export function website(text) {
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  const { protocol, hostname, username, href } = URL.canParse(full) ? new URL(full) : {};
  return protocol === "https:" && hostname.includes(".") && !username ? href : null;
}
/** The same address, as people read it. */
export const readable = (href) => href.replace("https://", "").replace(/\/$/, "");
/** What a space is called: its website's address, or the name an older space has. */
export const nameOfSpace = (name) => (website(name) ? readable(website(name)) : name);
export function siteLink(name) {
  const href = website(name);
  return href ? element("a", { href, target: "_blank", rel: "noopener noreferrer nofollow" }, readable(href)) : name;
}
export const failure = (error) => element("p", { className: "error" }, problem(error));
