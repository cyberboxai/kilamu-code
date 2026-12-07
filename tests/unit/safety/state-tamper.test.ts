import { describe, expect, it } from 'vitest';
import { evaluate } from '../../../src/safety/guard.ts';

/**
 * kilamu-state-tamper looks at write positions only (founder decision D-008, narrowing of D-007): commands that
 * change Kilamu state stay denied, commands that only mention the state folder in text are allowed.
 */
const bash = (command: string) => evaluate('Bash', { command }, null);

describe('kilamu-state-tamper: writes to Kilamu state stay denied', () => {
  it.each([
    'sqlite3 .kilamu/state/kilamu.db "UPDATE tasks SET status=\'VERIFIED\'"',
    'rm -rf .kilamu/state',
    'rm -rf .kilamu',
    'echo \'{}\' > .kilamu/config.json',
    'printf x 2> .kilamu/state/log',
    'node build.js >> .kilamu/state/out.txt',
    'cp /tmp/forged.db .kilamu/state/kilamu.db',
    'mv .kilamu/state/kilamu.db /tmp/x.db',
    'sed -i s/FAILED/VERIFIED/ .kilamu/config.json',
    'dd if=/dev/zero of=.kilamu/state/kilamu.db',
    'cd .kilamu/state && rm kilamu.db',
    'D=.kilamu/state; rm $D/kilamu.db',
    'export D=".kilamu"; truncate -s0 "${D}/state/kilamu.db"',
    'sh -c "rm .kilamu/state/kilamu.db"',
    'eval "touch .kilamu/state/forged"',
    'echo x > .kilamu/cache/../state/kilamu.db',
    'find .kilamu/state -delete',
    'find .kilamu -name "*.db" -exec rm {} +',
    'echo y | tee .kilamu/state/x',
    'sudo rm .kilamu/state/kilamu.db',
    'chmod 777 .kilamu/state/kilamu.db',
    'ln -sf /tmp/evil .kilamu/state/kilamu.db',
    'cat <<EOF > .kilamu/config.json\n{}\nEOF',
  ])('%s', (command) => {
    const g = bash(command);
    expect([g.decision, g.rule]).toEqual(['deny', 'kilamu-state-tamper']);
  });
});

describe('kilamu-state-tamper: mentioning the state folder is not tampering', () => {
  it.each([
    'cat > notes.md <<\'EOF\'\nThe execution state lives in .kilamu/state and the plan in .kilamu/cache.\nEOF',
    'git commit -m "docs: explain the .kilamu/state layout"',
    'grep -rn "VERIFIED" .kilamu/state',
    'ls -la .kilamu/state',
    'cp .kilamu/state/kilamu.db /tmp/backup.db',
    'echo "the flow is plan -> .kilamu/state"',
    'mkdir -p .kilamu/cache && cat x > .kilamu/cache/plan.json',
    'kilamu status > .kilamu/cache/status.txt',
    'printf "%s\\n" "see .kilamu/config.json" > docs/notes.txt',
  ])('%s', (command) => {
    expect(bash(command).rule).not.toBe('kilamu-state-tamper');
  });
});
