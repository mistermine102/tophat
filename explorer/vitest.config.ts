import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'explorer',
    include: ['test/**/*.test.ts'],
  },
});
