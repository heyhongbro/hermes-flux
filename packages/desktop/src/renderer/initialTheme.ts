import { resolveSkinId } from '@hermes-flux/ui/skins';

// Capacitor sets data-appearance before this script. Preserve its system preference.
const root = document.documentElement;
if (!root.dataset.appearance) {
  try {
    root.dataset.theme = resolveSkinId(localStorage.getItem('hermes_flux_theme') || localStorage.getItem('hermes_aura_theme'));
  // gate-degrade: a blocked storage partition leaves the safe HTML default in place.
  } catch {
    root.dataset.theme = 'obsidian-gold';
  }
}
