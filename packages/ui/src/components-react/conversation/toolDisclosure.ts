// The stream writer and React own different DOM trees. Retain disclosure
// choices only for this message, including when reads move into a group.
export function snapshot(root: HTMLElement) {
  const choices = new Map<string, boolean>();
  for (const row of Array.from(root.querySelectorAll<HTMLDetailsElement>('details[data-tool-id]'))) {
    const id = row.dataset.toolId;
    if (!id) continue;
    // Execution changes the summary only. Preserve both explicit choices across patches.
    choices.set(id, row.open);
  }
  return (target: HTMLElement) => {
    const rows = target.querySelectorAll<HTMLDetailsElement>('details[data-tool-id]');
    for (const row of Array.from(rows).reverse()) {
      const id = row.dataset.toolId;
      if (!id) continue;
      const open = choices.get(id);
      if (open !== undefined) row.open = open;
      else if (!id.startsWith('call:') && row.querySelector('details[open]')) row.open = true;
    }
  };
}

export function replaceToolMarkup(root: HTMLElement, html: string): void {
  const restore = snapshot(root);
  root.innerHTML = html;
  restore(root);
}
