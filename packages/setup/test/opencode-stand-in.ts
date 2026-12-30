#!/usr/bin/env node
// Answers like OpenCode 2.7 to the commands that the setup uses. It keeps its state in the home folder, where the tests read it.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const path = join(process.env.HOME!, 'opencode-state.json');
type Credential = { id: string; [field: string]: unknown };
const state: { plugins: string[]; credentials: Credential[]; calls: string[] } = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { plugins: [], credentials: [], calls: [] };
const args = process.argv.slice(2);
const [group, action, name = '', id] = args;
state.calls.push(args.join(' '));
const fail = (text: string) => (console.error(text), (process.exitCode = 1));
const add = (one: Credential) => state.credentials.push({ integrationID: 'another', label: 'Another', active: true, ...one });

if (group === '--version') console.log(`opencode v${process.env.OPENCODE_IS ?? '2.7.0'}`);
else if (group === 'reload') console.log('Configuration reloaded');
// The real one answers before its plugins are loaded, so its list is always empty here. Its settings name them.
else if (group === 'plugin' && action === 'list') console.log('No plugins found');
else if (group === 'debug' && action === 'config') console.log(JSON.stringify([{ type: 'document', path: 'opencode.json', info: { plugins: state.plugins } }], null, 2));
else if (group === 'plugin' && action === 'add') state.plugins = [...new Set([...state.plugins, name])];
else if (group === 'plugin' && action === 'remove') state.plugins = state.plugins.filter((one) => one !== name);
else if (group === 'auth' && action === 'export') console.log(JSON.stringify(state.credentials));
else if (group === 'auth' && action === 'import') {
  for (const one of JSON.parse(readFileSync(0, 'utf8')) as Credential[]) if (!state.credentials.some((other) => other.id === one.id)) add(one);
} else if (group === 'auth' && action === 'login') {
  if (state.plugins.length && args.includes('--standalone')) add({ id: 'cred_browser', value: { type: 'oauth' } });
  else fail(`Integration not found: ${name}`);
} else if (group === 'auth' && action === 'logout') state.credentials = state.credentials.filter((one) => one.id !== id);
else fail(`Unknown command: ${args.join(' ')}`);
writeFileSync(path, JSON.stringify(state));
