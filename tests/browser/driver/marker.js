// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only (never in a release build): a content script registered as the
// existing ones are (content/scripts.json), which marks the page it went
// into, so a test can tell whether a paused site got any.
document.documentElement.dataset.ilcontoInjected = String(Number(document.documentElement.dataset.ilcontoInjected || 0) + 1);
