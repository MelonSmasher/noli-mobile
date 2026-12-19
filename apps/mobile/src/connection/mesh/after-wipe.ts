/**
 * The node's start, only once the 0.1.x wipe is done (section 6.1 of .noli-port/PORT-PLAN.md): the
 * wipe removes 0.1.x's Mesh identity, so nothing opens the node before it. `wiped` never rejects;
 * while the storage gate is closed it stays pending, and so does the start.
 */
export const afterWipe =
  <A>(wiped: () => Promise<void>, start: () => Promise<A>) =>
  (): Promise<A> =>
    wiped().then(start);
