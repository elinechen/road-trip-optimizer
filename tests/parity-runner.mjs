import { readFileSync } from 'node:fs';
import { plan, InputError, DataUnavailable } from '../web/planner.mjs';

const batch = JSON.parse(readFileSync(0, 'utf8'));
const results = batch.items.map(({ input }) => {
  try {
    return { result: plan(batch.data, input) };
  } catch (error) {
    if (error instanceof InputError || error instanceof DataUnavailable) {
      return { kind: error instanceof InputError ? 'input' : 'data' };
    }
    throw error;
  }
});
process.stdout.write(JSON.stringify(results));
