// The review shows exactly the question the channel will ask.
export const openingPoll = {
  question: 'Have you liked and subscribed? Please support the channel.',
  options: ['Yes, both!', 'Liked', 'Subscribed', 'Not yet'],
}

export function wantsOpeningPoll(value: unknown, madeForKids: boolean) {
  return value === true && !madeForKids
}
