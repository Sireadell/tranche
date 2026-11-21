// Reusable rule pieces. They are plain text, inlined by the compiler wherever they are
// called, so a rule using a block compiles to the same bytes as the same rule written out.
// Names such as quiet, live and due are the fixed input pins, visible inside every block.

export const BLOCKS = {
  SilenceIsYes: {
    params: ['ok', 'objected'],
    body: 'ok | (quiet & !objected)',
    about: 'Part is good when a confirmer said yes, or the quiet window passed and nobody objected.',
    usedBy: ['freelance-draft-signoff'],
  },
  LiveOrConfirmed: {
    params: ['ok', 'objected'],
    body: 'ok | (live & quiet & !objected)',
    about: 'Part is good when a confirmer said yes, or code is live, the quiet window passed and nobody objected.',
    usedBy: ['hackathon-halves'],
  },
  InOrder: {
    params: ['prevPaid', 'ok'],
    body: 'prevPaid & ok',
    about: 'Part can pay only after the part before it has paid.',
    usedBy: ['grant-milestones'],
  },
  AfterDue: {
    params: ['x'],
    body: 'x & due',
    about: 'Holds a condition back until the due date has passed.',
    usedBy: ['grant-milestones'],
  },
};

/** The block definition as rule text, ready to paste into a chip file. */
export function blockText(name) {
  const b = BLOCKS[name];
  if (!b) throw new Error('No block called ' + name);
  return `block ${name}(${b.params.join(', ')}) = ${b.body}`;
}
