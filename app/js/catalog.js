// The three starting chips, in plain words. The rule text itself lives in lib/templates.
export const TEMPLATES = [
  {
    id: 'hackathon-halves',
    file: '/lib/templates/hackathon-halves.chip',
    title: 'Hackathon halves',
    who: 'An organiser paying a winner in two parts',
    what: 'Half is paid the moment the winner accepts. The other half is paid when the judges confirm, or when the project is live, the winner has said done, and nobody objects during the quiet window.',
    parts: ['Half on accept', 'Half when live or confirmed'],
    amounts: [500, 500],
    story: 'Winner takes 500 now. Two of three judges confirm, and the other 500 follows.',
  },
  {
    id: 'freelance-draft-signoff',
    file: '/lib/templates/freelance-draft-signoff.chip',
    title: 'Freelancer draft, then sign-off',
    who: 'A client paying a freelancer in two parts',
    what: 'The first part is paid when the client approves the draft. The second part is paid on sign-off, or after the quiet window if the client goes silent and nobody objects.',
    parts: ['Draft approved', 'Sign-off or silence'],
    amounts: [400, 600],
    story: 'Client approves the draft, 400 is paid. The client goes quiet, and after the window the 600 is paid.',
  },
  {
    id: 'grant-milestones',
    file: '/lib/templates/grant-milestones.chip',
    title: 'Grant milestones',
    who: 'A fund paying a team in three steps',
    what: 'Three parts, paid strictly in order, each when enough reviewers confirm. The last one is held back until the due date has passed.',
    parts: ['Milestone 1', 'Milestone 2', 'Milestone 3 (not before due date)'],
    amounts: [300, 300, 400],
    story: 'Reviewers confirm milestone 1, then 2. Milestone 3 waits for its due date, then pays.',
  },
];

export const PIN_WORDS = {
  accepted: 'The winner accepted',
  ok0: 'Confirmers said part 0 is done',
  ok1: 'Confirmers said part 1 is done',
  ok2: 'Confirmers said part 2 is done',
  ok3: 'Confirmers said part 3 is done',
  live: 'Code is live at the target address',
  due: 'The due date has passed',
  quiet: 'The quiet window has passed',
  object: 'A confirmer objects right now',
  expired: 'The end date has passed',
  pay0: 'Pay part 0',
  pay1: 'Pay part 1',
  pay2: 'Pay part 2',
  pay3: 'Pay part 3',
  refund: 'Refund what is left',
};

export async function loadTemplate(t) {
  const r = await fetch(t.file);
  if (!r.ok) throw new Error('Could not load ' + t.title);
  return r.text();
}
