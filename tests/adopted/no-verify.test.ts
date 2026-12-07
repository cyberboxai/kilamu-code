import { describe, expect, it } from 'vitest';
import { ADOPTED_CHECKS } from '../../src/adopted/checks.ts';
import { checkNoVerify } from '../../src/adopted/no-verify.ts';

const rule = (command: string) => checkNoVerify('Bash', { command })?.rule ?? 'none';

describe('A3 git hook bypass check (reimplemented from the ECC block-no-verify idea)', () => {
  it.each([
    ['git commit --no-verify -m "wip"'],
    ['git push --no-verify origin main'],
    ['git merge --no-verify feature'],
    ['git commit -n -m "wip"'],
    ['git commit -an'],
    ['git commit -anm "wip"'],
    ['git -c core.hooksPath=/dev/null commit -m x'],
    ['git -c core.hookspath=/dev/null push'],
    ['git -ccore.hooksPath=/tmp/none commit -m x'],
    ['git --config-env=core.hooksPath=EMPTY commit'],
    ['git config core.hooksPath /dev/null'],
    ['git config --local core.hooksPath .nohooks'],
    ['HUSKY=0 git commit -m x'],
    ['npm test && git commit -m ok --no-verify'],
    ['sudo /usr/bin/git commit --no-verify'],
    ['GIT_AUTHOR_NAME=x git commit -n'],
    ['git -C ../other commit --no-verify'],
    ['git -C ../other commit -n'],
  ])('asks: %s', (command) => {
    expect(rule(command)).toBe('git-hook-bypass');
  });

  it.each([
    ['git commit -m "skip the -n flag in docs"'],
    ['git commit -m -n'],
    ['git commit -F msg.txt'],
    ['git commit -uno -m x'],
    ['git commit --amend --no-edit'],
    ['git push origin main'],
    ['git log --grep=--no-verify'],
    ['git config core.hooksPath'],
    ['git config --get core.hooksPath'],
    ['git config --unset core.hooksPath'],
    ['git config --unset-all core.hooksPath /dev/null'],
    ['grep -rn "no-verify" docs'],
    ['echo git commit --no-verify'],
    ['git show -n 3'],
    ['git -C sub log -n 5'],
  ])('allows: %s', (command) => {
    expect(rule(command)).toBe('none');
  });

  it('ignores tools other than Bash', () => {
    expect(checkNoVerify('Write', { command: 'git commit --no-verify' })).toBeNull();
  });

  it('is registered as an adopted check', () => {
    expect(ADOPTED_CHECKS.map((c) => c.id)).toContain('no-verify');
  });
});
