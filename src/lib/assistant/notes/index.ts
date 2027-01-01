import type { Feature } from '../registry';

/** 转给它、记下来。还没做 */
export const notes: Feature = {
  key: 'n',
  async execute() {
    throw new Error('not ready');
  },
};
