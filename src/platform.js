// Platform detection helpers so shortcuts, hints and tooltips match the OS.
// macOS uses ⌘ (Meta); Linux and Windows use Ctrl.

export const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(
  `${navigator.platform || ''} ${navigator.userAgent || ''}`
);

export const MOD_LABEL = IS_MAC ? '⌘' : 'Ctrl';

// Prefix used when showing key combos, e.g. "⌘O" on macOS vs "Ctrl+O" on Linux.
export const MOD_COMBO = IS_MAC ? '⌘' : 'Ctrl+';

export function isPrimaryMod(event) {
  return IS_MAC ? event.metaKey : event.ctrlKey;
}

export function modClickLabel() {
  return IS_MAC ? '⌘-click' : 'Ctrl-click';
}

export function modClickTitle(action) {
  return `${IS_MAC ? '⌘' : 'Ctrl'}-click to ${action}`;
}
