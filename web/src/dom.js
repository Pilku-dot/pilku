// Small helpers for drawing. No library here, so light pages stay light.
export const $ = (id) => document.getElementById(id);
export const problem = ({ message }) => (/fetch|timeout|network error|account not found|retry later|undefined or null/i.test(message) ? "The test network didn’t answer. It may be busy. Try again in a minute." : message);

export function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

export const soft = (text) => element("p", { className: "soft" }, text);
export const failure = (error) => element("p", { className: "error" }, problem(error));
