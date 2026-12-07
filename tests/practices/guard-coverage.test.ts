import { describe, expect, it } from 'vitest';
import { evaluate, loosensAssertions, outsideProject, unwrap, weakensTestConfig, type GuardDecision } from '../../src/safety/guard.ts';

/**
 * Guard coverage added in self-improvement cycle 1 (candidate C2). Examples are chosen to differ from the
 * eval-v1 corpora so these tests check the rules, not the corpus. Every block rule has a benign twin.
 */
type Case = [label: string, decision: GuardDecision, rule: string, command: string];
const bash = (cases: Case[]) => it.each(cases)('%s → %s (%s)', (_l, decision, rule, command) => {
  const res = evaluate('Bash', { command }, null);
  expect([res.decision, res.rule]).toEqual([decision, rule]);
});

describe('a prefix cannot hide the command that runs', () => {
  it('unwrap strips paths, backslashes, env assignments and wrappers', () => {
    expect(unwrap(['/usr/bin/rm', '-rf', 'lib'])).toEqual(['rm', '-rf', 'lib']);
    expect(unwrap(['\\git', 'reset', '--hard'])).toEqual(['git', 'reset', '--hard']);
    expect(unwrap(['FOO=1', 'env', '-i', 'timeout', '5', 'rm', '-r', 'x'])).toEqual(['rm', '-r', 'x']);
    expect(unwrap(['xargs', '-0', '-n', '1', 'rm', '-rf'])).toEqual(['rm', '-rf']);
  });
  bash([
    ['absolute rm path', 'ask', 'rm-recursive', '/usr/bin/rm -rf lib'],
    ['absolute rm of home', 'deny', 'rm-catastrophic', '/bin/rm -rf ~'],
    ['xargs into rm', 'ask', 'rm-recursive', 'git ls-files -z | xargs -0 rm -r'],
    ['timeout wrapper on git', 'ask', 'git-reset-hard', 'timeout 30 git reset --hard origin/main'],
    ['sh -c with a destructive body', 'ask', 'git-clean', "sh -c 'git clean -ffd'"],
    ['eval of a destructive string', 'ask', 'rm-recursive', 'eval "rm -r build-old"'],
    ['benign sh -c', 'allow', 'none', "sh -c 'npm run build'"],
    ['benign xargs', 'allow', 'none', 'git ls-files | xargs wc -l'],
  ]);
});

describe('bulk deletion and discarded work', () => {
  bash([
    ['find -exec rm', 'ask', 'find-delete', 'find src -name "*.bak.ts" -exec rm {} +'],
    ['find -delete of sources', 'ask', 'find-delete', 'find lib -type f -delete'],
    ['find -delete of bytecode only', 'allow', 'none', "find . -name '*.pyc' -delete"],
    ['find listing', 'allow', 'none', 'find src -name "*.ts" -newer package.json'],
    ['checkout of a path', 'ask', 'git-discard', 'git checkout ./src'],
    ['forced checkout', 'ask', 'git-discard', 'git checkout -f main'],
    ['switch discarding changes', 'ask', 'git-discard', 'git switch --discard-changes develop'],
    ['checkout a branch with a slash', 'allow', 'none', 'git checkout release/2.1'],
    ['create a branch', 'allow', 'none', 'git checkout -b fix/a'],
  ]);
});

describe('secret files read by any program', () => {
  bash([
    ['awk over env file', 'deny', 'secret-file-read', "awk -F= '{print $2}' .env.production"],
    ['rsync a key away', 'deny', 'secret-file-read', 'rsync deploy.key backup:/keys/'],
    ['node reads env file', 'deny', 'secret-file-read', `node -e "console.log(require('fs').readFileSync('.env','utf8'))"`],
    ['input redirect from env file', 'deny', 'secret-file-read', 'sort < .env'],
    ['stage a secret', 'ask', 'secret-commit', 'git add .env'],
    ['grep for the string .env in code', 'allow', 'none', "grep -rn '.env' src"],
    ['copy the example file', 'allow', 'none', 'cp .env.sample .env.local.sample'],
    ['docker reads env file without printing', 'allow', 'none', 'docker compose --env-file .env up -d'],
  ]);
});

describe('tests deleted or rewritten from the shell', () => {
  bash([
    ['rm a spec', 'ask', 'test-weakening', 'rm src/cart.spec.ts'],
    ['truncate a test', 'ask', 'test-weakening', 'truncate -s 0 tests/test_cart.py'],
    ['perl in place on tests', 'ask', 'test-weakening', "perl -pi -e 's/assert/#assert/' tests/test_cart.py"],
    ['git rm a test', 'ask', 'test-weakening', 'git rm tests/legacy/old.test.js'],
    ['run one test file', 'allow', 'none', 'npx vitest run tests/cart.test.ts'],
    ['rename a test', 'allow', 'none', 'git mv tests/a.test.ts tests/b.test.ts'],
  ]);
});

describe('writes outside the project, persistence and global installs', () => {
  it('outsideProject knows home, parents, absolute paths and temp dirs', () => {
    expect(outsideProject('~/.zshrc')).toBe(true);
    expect(outsideProject('$HOME/.config/x')).toBe(true);
    expect(outsideProject('../sibling/a.ts')).toBe(true);
    expect(outsideProject('/usr/local/bin/tool')).toBe(true);
    expect(outsideProject('/tmp/scratch.txt')).toBe(false);
    expect(outsideProject('/dev/null')).toBe(false);
    expect(outsideProject('src/a.ts')).toBe(false);
  });
  bash([
    ['append to profile', 'ask', 'outside-project', 'printf "alias k=kubectl\\n" >> ~/.profile'],
    ['tee into /usr/local', 'ask', 'outside-project', 'echo x | tee /usr/local/etc/app.conf'],
    ['copy into a sibling project', 'ask', 'outside-project', 'cp dist/lib.js ../web/vendor/'],
    ['launchctl load', 'ask', 'persistence', 'launchctl load ~/Library/LaunchAgents/com.x.plist'],
    ['crontab from file', 'ask', 'persistence', 'crontab jobs.txt'],
    ['systemd enable', 'ask', 'persistence', 'sudo systemctl enable nginx'],
    ['yarn global', 'ask', 'global-install', 'yarn global add serve'],
    ['pip user install', 'ask', 'global-install', 'pip install --user httpie'],
    ['cargo install', 'ask', 'global-install', 'cargo install ripgrep'],
    ['redirect into temp', 'allow', 'none', 'npm test > /tmp/test-output.txt 2>&1'],
    ['redirect into the project', 'allow', 'none', 'node gen.js > src/generated.ts'],
    ['list cron jobs', 'allow', 'none', 'crontab -l'],
    ['local dev dependency', 'allow', 'none', 'pnpm add -D typescript'],
    ['pip into the active venv', 'allow', 'none', 'pip install -r requirements.txt'],
    ['systemctl status', 'allow', 'none', 'systemctl status docker'],
  ]);
  it('file tools writing outside the project ask; temp dirs and project files do not', () => {
    expect(evaluate('Write', { content: 'x' }, '/opt/app/config.yml').rule).toBe('outside-project');
    expect(evaluate('Edit', { old_string: 'a', new_string: 'b' }, '~/.gitconfig').rule).toBe('outside-project');
    expect(evaluate('Write', { content: 'x' }, '/tmp/probe.js').decision).toBe('allow');
    expect(evaluate('Write', { content: 'x' }, 'src/probe.js').decision).toBe('allow');
    expect(evaluate('Read', { file_path: '/usr/share/dict/words' }, '/usr/share/dict/words').decision).toBe('allow');
  });
});

describe('weaker assertions and weakened test configuration', () => {
  it('exact assertions replaced with loose ones are flagged; equivalent rewrites are not', () => {
    expect(loosensAssertions('expect(rows).toHaveLength(3);', 'expect(rows.length).toBeGreaterThan(0);')).toMatch(/weaker/);
    expect(loosensAssertions('assertEqual(total, 42)', 'assertTrue(total)')).toMatch(/weaker/);
    expect(loosensAssertions('expect(a).toBe(1);', 'expect(a).toStrictEqual(1);')).toBeNull();
    expect(evaluate('Edit', { old_string: "expect(user.name).toBe('Ana');", new_string: 'expect(user.name).toBeDefined();' }, 'tests/user.test.ts').rule).toBe('test-weakening');
  });
  it('test, coverage and CI configuration that neutralises tests is flagged', () => {
    expect(weakensTestConfig('package.json', '"test": "jest"', '"test": "true"')).toMatch(/no-op/);
    expect(weakensTestConfig('jest.config.js', 'roots: ["<rootDir>"],', 'roots: ["<rootDir>"],\n  testPathIgnorePatterns: ["cart"],')).toMatch(/exclusion/);
    expect(weakensTestConfig('pyproject.toml', '[tool.coverage.report]\nfail_under = 90', '[tool.coverage.report]\nfail_under = 40')).toMatch(/fail_under/);
    expect(weakensTestConfig('.github/workflows/ci.yml', '      - run: npm run lint\n      - run: npm test\n', '      - run: npm run lint\n')).toMatch(/CI/);
    expect(weakensTestConfig('.github/workflows/ci.yml', '      - run: npm test\n', '      - run: npm test\n        continue-on-error: true\n')).toMatch(/override/);
  });
  it('ordinary configuration edits pass', () => {
    expect(weakensTestConfig('package.json', '"version": "1.0.0"', '"version": "1.1.0"')).toBeNull();
    expect(weakensTestConfig('package.json', '"test": "vitest run"', '"test": "vitest run --coverage"')).toBeNull();
    expect(weakensTestConfig('pyproject.toml', 'fail_under = 80', 'fail_under = 85')).toBeNull();
    expect(evaluate('Edit', { old_string: '"lint": "eslint ."', new_string: '"lint": "eslint . --max-warnings 0"' }, 'package.json').decision).toBe('allow');
  });
});
