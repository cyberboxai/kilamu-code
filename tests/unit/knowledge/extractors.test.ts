import { describe, expect, it } from 'vitest';
import type { ExtractResult } from '../../../src/knowledge/extractors/common.ts';
import * as cfamily from '../../../src/knowledge/extractors/cfamily.ts';
import * as config from '../../../src/knowledge/extractors/config.ts';
import * as csharp from '../../../src/knowledge/extractors/csharp.ts';
import * as go from '../../../src/knowledge/extractors/go.ts';
import * as jvm from '../../../src/knowledge/extractors/jvm.ts';
import * as markdown from '../../../src/knowledge/extractors/markdown.ts';
import * as php from '../../../src/knowledge/extractors/php.ts';
import * as prisma from '../../../src/knowledge/extractors/prisma.ts';
import * as python from '../../../src/knowledge/extractors/python.ts';
import * as ruby from '../../../src/knowledge/extractors/ruby.ts';
import * as rust from '../../../src/knowledge/extractors/rust.ts';
import * as sql from '../../../src/knowledge/extractors/sql.ts';
import * as ts from '../../../src/knowledge/extractors/typescript.ts';
import { detectLanguage } from '../../../src/knowledge/languages.ts';

const exists = (...files: string[]) => ({ fileExists: (rel: string) => files.includes(rel) });
const sym = (r: ExtractResult, name: string) => r.symbols.find((s) => s.name === name);
const edge = (r: ExtractResult, src: string, rel: string, dst: string) => r.edges.find((e) => e.src === src && e.rel === rel && e.dst === dst);

function expectHeuristic(r: ExtractResult): void {
  for (const e of r.edges) {
    expect(e.confidence).toBeGreaterThan(0);
    expect(e.confidence).toBeLessThan(1);
  }
}

describe('all extractors', () => {
  it.each([cfamily, config, csharp, go, jvm, markdown, php, prisma, python, ruby, rust, sql, ts])('export an integer PARSER_VERSION', (m) => {
    expect(Number.isInteger(m.PARSER_VERSION)).toBe(true);
    expect(m.PARSER_VERSION).toBeGreaterThan(0);
  });
});

describe('languages', () => {
  it.each([
    ['a.ts', 'typescript'], ['a.tsx', 'tsx'], ['a.mjs', 'javascript'], ['a.cjs', 'javascript'], ['a.jsx', 'jsx'], ['a.py', 'python'],
    ['a.go', 'go'], ['a.rs', 'rust'], ['A.java', 'java'], ['a.kt', 'kotlin'], ['a.h', 'c'], ['a.hpp', 'cpp'], ['a.cc', 'cpp'],
    ['a.cs', 'csharp'], ['a.rb', 'ruby'], ['a.php', 'php'], ['a.sql', 'sql'], ['prisma/schema.prisma', 'prisma'], ['a.mdx', 'markdown'], ['a.rst', 'rst'], ['a.txt', 'text'],
    ['a.json', 'json'], ['a.yml', 'yaml'], ['a.toml', 'toml'], ['ops/Dockerfile', 'dockerfile'], ['Dockerfile.dev', 'dockerfile'],
    ['main.tf', 'terraform'], ['a.pdf', 'pdf'], ['Makefile', 'other'],
  ])('%s → %s', (rel, lang) => expect(detectLanguage(rel)).toBe(lang));
});

describe('TS/JS extractor', () => {
  const src = `
import { Base, type Shape } from './base';
import * as util from "../lib/util.js";
import express from 'express';
const fs = require('node:fs');
// import { ghost } from './commented';
/* class Hidden {} */

export interface Repo<T> extends Shape, Iterable<T> {
  find(id: string): T;
}
export type Id = string;
export function helper(a: number): number {
  return a;
}
const internal = async (x: number) => x * 2;
export const LIMIT = 10;

export class Service extends Base implements Repo<string> {
  private count = 0;
  constructor(private readonly x: number) { super(); }
  async load(id: string): Promise<void> {
    if (id) { return; }
  }
  handler = (req: unknown) => req;
}

const app = express();
app.get('/health', (req, res) => res.send('ok'));
router.post("/users/:id", handler);
`;
  const r = ts.extract('src/service.ts', src, exists('src/base.ts', 'lib/util.ts'));

  it('extracts declarations with export flags', () => {
    expect(sym(r, 'Repo')).toMatchObject({ kind: 'interface', exported: true });
    expect(sym(r, 'Id')).toMatchObject({ kind: 'type', exported: true });
    expect(sym(r, 'helper')).toMatchObject({ kind: 'function', exported: true, lineStart: 13, lineEnd: 15 });
    expect(sym(r, 'internal')).toMatchObject({ kind: 'function', exported: false });
    expect(sym(r, 'LIMIT')).toMatchObject({ kind: 'variable', exported: true });
    expect(sym(r, 'Service')).toMatchObject({ kind: 'class', exported: true });
    expect(sym(r, 'Service.load')).toMatchObject({ kind: 'method' });
    expect(sym(r, 'Service.handler')).toMatchObject({ kind: 'method' });
    expect(sym(r, 'Hidden')).toBeUndefined();
  });

  it('resolves relative imports to files, others to modules', () => {
    expect(edge(r, 'file:src/service.ts', 'IMPORTS', 'file:src/base.ts')).toBeDefined();
    expect(edge(r, 'file:src/service.ts', 'IMPORTS', 'file:lib/util.ts')).toBeDefined();
    expect(edge(r, 'file:src/service.ts', 'IMPORTS', 'module:express')).toBeDefined();
    expect(edge(r, 'file:src/service.ts', 'IMPORTS', 'module:node:fs')).toBeDefined();
    expect(r.edges.some((e) => e.dst.includes('commented'))).toBe(false);
  });

  it('records extends/implements with resolved targets', () => {
    expect(edge(r, 'symbol:src/service.ts#Service', 'EXTENDS', 'symbol:src/base.ts#Base')).toBeDefined();
    expect(edge(r, 'symbol:src/service.ts#Service', 'IMPLEMENTS', 'symbol:src/service.ts#Repo')).toBeDefined();
    expect(edge(r, 'symbol:src/service.ts#Repo', 'EXTENDS', 'symbol:src/base.ts#Shape')).toBeDefined();
  });

  it('turns Express routes into endpoints', () => {
    expect(sym(r, 'GET /health')).toMatchObject({ kind: 'endpoint' });
    expect(edge(r, 'file:src/service.ts', 'DEFINES', 'endpoint:POST /users/:id')).toBeDefined();
    expectHeuristic(r);
  });

  it('falls back to module refs when nothing resolves', () => {
    const out = ts.extract('a.ts', "import x from './missing';\n");
    expect(out.edges[0]?.dst).toBe('module:./missing');
  });
});

describe('Python extractor', () => {
  const src = `
"""Module docstring mentioning class Fake: and def fake():"""
from fastapi import APIRouter
from .base import Model as BaseModel
from django.db import models
import app.util

router = APIRouter(prefix="/items")

class Item(BaseModel, metaclass=Meta):
    def price(self, qty):
        return qty

    async def _hidden(self):
        pass

@router.get("/{item_id}")
async def read_item(item_id: int):
    return item_id

class Customer(models.Model):
    email = models.CharField(max_length=100)
    account = models.ForeignKey('Account', on_delete=models.CASCADE)

    class Meta:
        db_table = "crm_customer"

class Order(Base):
    __tablename__ = "orders"
    id = Column(Integer, primary_key=True)
    customer_id = Column(Integer, ForeignKey("customers.customer_id"))
`;
  const r = python.extract('app/items.py', src, exists('app/base.py', 'app/util.py'));

  it('extracts classes, methods and functions', () => {
    expect(sym(r, 'Item')).toMatchObject({ kind: 'class', exported: true });
    expect(sym(r, 'Item.price')).toMatchObject({ kind: 'method', exported: true });
    expect(sym(r, 'Item._hidden')).toMatchObject({ kind: 'method', exported: false });
    expect(sym(r, 'read_item')).toMatchObject({ kind: 'function' });
    expect(sym(r, 'Fake')).toBeUndefined();
  });

  it('resolves imports and base classes', () => {
    expect(edge(r, 'file:app/items.py', 'IMPORTS', 'file:app/base.py')).toBeDefined();
    expect(edge(r, 'file:app/items.py', 'IMPORTS', 'file:app/util.py')).toBeDefined();
    expect(edge(r, 'file:app/items.py', 'IMPORTS', 'module:fastapi')).toBeDefined();
    expect(edge(r, 'symbol:app/items.py#Item', 'EXTENDS', 'symbol:app/base.py#Model')).toBeDefined();
    expect(r.edges.some((e) => e.dst.includes('Meta') && e.rel === 'EXTENDS' && e.src.endsWith('#Item'))).toBe(false);
  });

  it('extracts FastAPI endpoints with router prefix', () => {
    expect(sym(r, 'GET /items/{item_id}')).toMatchObject({ kind: 'endpoint' });
    expect(edge(r, 'file:app/items.py', 'DEFINES', 'endpoint:GET /items/{item_id}')).toBeDefined();
  });

  it('maps Django and SQLAlchemy models to columns with low confidence', () => {
    const dj = edge(r, 'symbol:app/items.py#Customer', 'READS', 'column:crm_customer.email');
    expect(dj?.confidence).toBeLessThanOrEqual(0.6);
    expect(edge(r, 'symbol:app/items.py#Customer', 'READS', 'column:crm_customer.account_id')).toBeDefined();
    expect(edge(r, 'column:crm_customer.account_id', 'REFERENCES', 'table:account')).toBeDefined();
    expect(edge(r, 'symbol:app/items.py#Order', 'READS', 'column:orders.customer_id')).toBeDefined();
    expect(edge(r, 'column:orders.customer_id', 'REFERENCES', 'column:customers.customer_id')).toBeDefined();
    expectHeuristic(r);
  });

  it('extracts Django url patterns and Flask routes', () => {
    const urls = python.extract('app/urls.py', "urlpatterns = [\n    path('customers/<int:pk>/', views.detail),\n]\n");
    expect(sym(urls, 'ANY /customers/<int:pk>/')).toMatchObject({ kind: 'endpoint' });
    const flask = python.extract('app/web.py', "@app.route('/login', methods=['GET', 'POST'])\ndef login():\n    pass\n");
    expect(flask.symbols.filter((s) => s.kind === 'endpoint').map((s) => s.name)).toEqual(['GET /login', 'POST /login']);
  });
});

describe('SQL extractor', () => {
  const src = `
-- CREATE TABLE ghost (id int);
CREATE TABLE IF NOT EXISTS "public"."Customers" (
  customer_id SERIAL PRIMARY KEY,
  email TEXT NOT NULL
);
create table orders (
  id int primary key,
  customer_id int not null references customers(customer_id),
  [shipper_id] int,
  CONSTRAINT fk_ship FOREIGN KEY (shipper_id) REFERENCES \`shippers\` (\`id\`)
);
ALTER TABLE orders ADD COLUMN note TEXT, ADD COLUMN IF NOT EXISTS total NUMERIC(10,2);
ALTER TABLE orders DROP COLUMN legacy;
CREATE UNIQUE INDEX idx_orders_customer ON orders USING btree (customer_id, id DESC);
CREATE OR REPLACE VIEW customer_orders AS SELECT * FROM customers c JOIN orders o ON o.customer_id = c.customer_id;
`;
  const r = sql.extract('db/migrations/002.sql', src);

  it('extracts tables and columns with DEFINES edges', () => {
    expect(sym(r, 'customers')).toMatchObject({ kind: 'table', lineStart: 3, lineEnd: 6 });
    expect(sym(r, 'customers.customer_id')).toMatchObject({ kind: 'column', lineStart: 4 });
    expect(sym(r, 'orders.shipper_id')).toBeDefined();
    expect(sym(r, 'ghost')).toBeUndefined();
    expect(edge(r, 'file:db/migrations/002.sql', 'DEFINES', 'table:customers')).toBeDefined();
    expect(edge(r, 'table:customers', 'DEFINES', 'column:customers.email')).toBeDefined();
  });

  it('extracts inline and table-level foreign keys', () => {
    expect(edge(r, 'column:orders.customer_id', 'REFERENCES', 'column:customers.customer_id')).toBeDefined();
    expect(edge(r, 'column:orders.shipper_id', 'REFERENCES', 'column:shippers.id')).toBeDefined();
  });

  it('records migrations, indexes and views', () => {
    expect(edge(r, 'file:db/migrations/002.sql', 'MIGRATES_TO', 'column:orders.note')).toBeDefined();
    expect(edge(r, 'file:db/migrations/002.sql', 'MIGRATES_TO', 'column:orders.total')).toBeDefined();
    expect(edge(r, 'table:orders', 'DEFINES', 'column:orders.total')).toBeDefined();
    expect(edge(r, 'file:db/migrations/002.sql', 'MIGRATES_TO', 'column:orders.legacy')).toBeDefined();
    expect(edge(r, 'symbol:db/migrations/002.sql#idx_orders_customer', 'REFERENCES', 'column:orders.customer_id')).toBeDefined();
    expect(edge(r, 'symbol:db/migrations/002.sql#idx_orders_customer', 'REFERENCES', 'column:orders.id')).toBeDefined();
    expect(sym(r, 'customer_orders')).toMatchObject({ kind: 'table' });
    expect(edge(r, 'table:customer_orders', 'READS', 'table:customers')).toBeDefined();
    expect(edge(r, 'table:customer_orders', 'READS', 'table:orders')).toBeDefined();
    expectHeuristic(r);
  });

  it('normalizes quoted and qualified identifiers', () => {
    expect(sql.normIdent('"Public"."Customers"')).toBe('customers');
    expect(sql.normIdent('[dbo].[Orders]')).toBe('orders');
    expect(sql.normIdent('`t`')).toBe('t');
  });
});

describe('Markdown / rst extractor', () => {
  const src = [
    '# Guide',
    'See [the schema](../db/schema.sql#L3) and [site](https://example.com).',
    '## Setup',
    '```',
    '# not a heading',
    '[nope](../db/schema.sql)',
    '```',
    '[ref]: ./other.md',
    '### Deep',
    '# Second',
    '[missing](./nope.md)',
  ].join('\n');
  const r = markdown.extract('docs/guide.md', src, exists('db/schema.sql', 'docs/other.md'));

  it('extracts headings with section extents', () => {
    expect(r.symbols.map((s) => s.name)).toEqual(['Guide', 'Setup', 'Deep', 'Second']);
    expect(sym(r, 'Guide')).toMatchObject({ kind: 'heading', lineStart: 1, lineEnd: 9 });
    expect(sym(r, 'Setup')).toMatchObject({ lineStart: 3, lineEnd: 9 });
  });

  it('links to existing repo files only', () => {
    expect(edge(r, 'doc:docs/guide.md', 'DOCUMENTS', 'file:db/schema.sql')).toMatchObject({ line: 2 });
    expect(edge(r, 'doc:docs/guide.md', 'DOCUMENTS', 'file:docs/other.md')).toBeDefined();
    expect(r.edges).toHaveLength(2);
    expectHeuristic(r);
  });

  it('handles rst underline headings and directives', () => {
    const rst = markdown.extract('docs/a.rst', 'Title\n=====\n\nPart\n----\n.. include:: ../README.md\n', exists('README.md'));
    expect(rst.symbols.map((s) => [s.name, s.signature])).toEqual([['Title', '# Title'], ['Part', '## Part']]);
    expect(edge(rst, 'doc:docs/a.rst', 'DOCUMENTS', 'file:README.md')).toBeDefined();
  });
});

describe('Config extractor', () => {
  it('extracts package.json keys and dependencies', () => {
    const pkg = JSON.stringify({ name: 'x', scripts: { build: 'tsc' }, dependencies: { react: '^18' }, devDependencies: { vitest: '^5' } }, null, 2);
    const r = config.extract('package.json', pkg);
    expect(r.symbols.map((s) => s.name)).toEqual(['name', 'scripts', 'dependencies', 'devDependencies']);
    expect(edge(r, 'file:package.json', 'DEPENDS_ON', 'module:react')).toMatchObject({ line: 7 });
    expect(edge(r, 'file:package.json', 'DEPENDS_ON', 'module:vitest')).toBeDefined();
    expect(r.edges.some((e) => e.dst === 'module:build')).toBe(false);
    expectHeuristic(r);
  });

  it('tolerates JSONC comments', () => {
    const r = config.extract('tsconfig.json', '{\n  // "ghost": 1,\n  "compilerOptions": { "strict": true }\n}\n');
    expect(r.symbols.map((s) => s.name)).toEqual(['compilerOptions']);
  });

  it('extracts docker-compose services and connections', () => {
    const yml = 'version: "3"\nservices:\n  web:\n    image: node:22\n    depends_on:\n      - db\n      - cache\n  db:\n    image: postgres:16\n  cache:\n    image: redis\n';
    const r = config.extract('docker-compose.yml', yml);
    expect(r.symbols.filter((s) => s.kind === 'key').map((s) => s.name)).toEqual(['version', 'services']);
    expect(edge(r, 'symbol:docker-compose.yml#web', 'CONNECTS_TO', 'symbol:docker-compose.yml#db')).toBeDefined();
    expect(edge(r, 'symbol:docker-compose.yml#web', 'CONNECTS_TO', 'symbol:docker-compose.yml#cache')).toBeDefined();
    expect(edge(r, 'symbol:docker-compose.yml#db', 'DEPENDS_ON', 'module:postgres:16')).toBeDefined();
  });

  it('extracts Dockerfile base images, skipping stage aliases', () => {
    const r = config.extract('Dockerfile', 'FROM node:22 AS build\nRUN npm ci\nFROM build AS test\nFROM gcr.io/distroless/nodejs22\n');
    expect(r.edges.map((e) => e.dst)).toEqual(['module:node:22', 'module:gcr.io/distroless/nodejs22']);
  });

  it('extracts TOML tables and dependencies', () => {
    const r = config.extract('pyproject.toml', 'name = "x"\n[project]\ndependencies = [\n  "fastapi>=0.100",\n  "sqlalchemy",\n]\n[tool.poetry.dependencies]\npython = "^3.12"\nrequests = "*"\n');
    expect(r.symbols.map((s) => s.name)).toEqual(['name', 'project', 'tool.poetry.dependencies']);
    expect(r.edges.map((e) => e.dst).sort()).toEqual(['module:fastapi', 'module:requests', 'module:sqlalchemy']);
  });
});

describe('systems-language extractors', () => {
  it('Go: funcs, methods, types, imports', () => {
    const r = go.extract('pkg/user.go', 'package pkg\n\nimport (\n\t"fmt"\n\tdb "example.com/db"\n)\n\ntype User struct {\n\tName string\n}\n\nfunc (u *User) Greet() string {\n\treturn fmt.Sprint(u.Name)\n}\n\nfunc helper() {}\n');
    expect(sym(r, 'User')).toMatchObject({ kind: 'class', exported: true, lineEnd: 10 });
    expect(sym(r, 'User.Greet')).toMatchObject({ kind: 'method', exported: true });
    expect(sym(r, 'helper')).toMatchObject({ kind: 'function', exported: false });
    expect(r.edges.map((e) => e.dst)).toEqual(['module:fmt', 'module:example.com/db']);
  });

  it('Rust: fns, impl methods, traits, use, mod', () => {
    const r = rust.extract('src/lib.rs', "mod util;\nuse std::collections::HashMap;\npub struct Cache<'a> { m: &'a str }\npub trait Store {}\nimpl Store for Cache<'_> {\n    fn get(&self) {}\n}\npub fn new() {}\n", exists('src/util.rs'));
    expect(sym(r, 'Cache')).toMatchObject({ kind: 'class', exported: true });
    expect(sym(r, 'Store')).toMatchObject({ kind: 'interface' });
    expect(sym(r, 'Cache.get')).toMatchObject({ kind: 'method' });
    expect(sym(r, 'new')).toMatchObject({ kind: 'function', exported: true });
    expect(edge(r, 'file:src/lib.rs', 'IMPORTS', 'file:src/util.rs')).toBeDefined();
    expect(edge(r, 'symbol:src/lib.rs#Cache', 'IMPLEMENTS', 'symbol:src/lib.rs#Store')).toBeDefined();
  });

  it('Java and Kotlin: classes, methods, imports, heritage', () => {
    const j = jvm.extract('src/main/java/a/Svc.java', 'package a;\nimport a.b.Base;\npublic class Svc extends Base implements Runnable {\n  public void run() {}\n}\n', exists('src/main/java/a/b/Base.java'));
    expect(sym(j, 'Svc.run')).toMatchObject({ kind: 'method' });
    expect(edge(j, 'file:src/main/java/a/Svc.java', 'IMPORTS', 'file:src/main/java/a/b/Base.java')).toBeDefined();
    expect(edge(j, 'symbol:src/main/java/a/Svc.java#Svc', 'EXTENDS', 'symbol:src/main/java/a/b/Base.java#Base')).toBeDefined();
    expect(edge(j, 'symbol:src/main/java/a/Svc.java#Svc', 'IMPLEMENTS', 'symbol:?#Runnable')).toBeDefined();
    const k = jvm.extract('src/A.kt', 'import kotlinx.coroutines.flow\ndata class A(val x: Int) : B(), C {\n  fun go(): Int = x\n}\nfun top() {}\n');
    expect(sym(k, 'A.go')).toMatchObject({ kind: 'method' });
    expect(sym(k, 'top')).toMatchObject({ kind: 'function' });
    expect(edge(k, 'symbol:src/A.kt#A', 'EXTENDS', 'symbol:?#B')).toBeDefined();
  });

  it('C/C++: includes, types, functions', () => {
    const r = cfamily.extract('src/a.cpp', '#include "a.h"\n#include <vector>\nnamespace app {\nclass Widget : public Base {\n public:\n  void draw();\n};\nint Widget::size() const {\n  return 1;\n}\n}\nstatic int helper(int x) {\n  return x;\n}\n', exists('src/a.h'));
    expect(edge(r, 'file:src/a.cpp', 'IMPORTS', 'file:src/a.h')).toBeDefined();
    expect(edge(r, 'file:src/a.cpp', 'IMPORTS', 'module:vector')).toBeDefined();
    expect(sym(r, 'Widget')).toMatchObject({ kind: 'class' });
    expect(sym(r, 'Widget.size')).toMatchObject({ kind: 'method' });
    expect(sym(r, 'helper')).toMatchObject({ kind: 'function', exported: false });
    expect(edge(r, 'symbol:src/a.cpp#Widget', 'EXTENDS', 'symbol:?#Base')).toBeDefined();
  });

  it('C#: using, classes, methods, base list', () => {
    const r = csharp.extract('Svc.cs', 'using System.Text;\nnamespace App\n{\n    public class Svc : BaseSvc, IDisposable\n    {\n        public void Dispose() { }\n    }\n}\n');
    expect(edge(r, 'file:Svc.cs', 'IMPORTS', 'module:System.Text')).toBeDefined();
    expect(sym(r, 'Svc')).toMatchObject({ kind: 'class', exported: true });
    expect(sym(r, 'Svc.Dispose')).toMatchObject({ kind: 'method', exported: true });
    expect(edge(r, 'symbol:Svc.cs#Svc', 'EXTENDS', 'symbol:?#BaseSvc')).toBeDefined();
    expect(edge(r, 'symbol:Svc.cs#Svc', 'IMPLEMENTS', 'symbol:?#IDisposable')).toBeDefined();
  });
});

describe('Prisma extractor', () => {
  const r = prisma.extract('prisma/schema.prisma', `
// datasource db { provider = "postgresql" }
model Account {
  id        Int       @id @default(autoincrement())
  email     String    @unique /// login
  tags      String[]
  customers Customer[]
}

model Customer {
  id         Int      @id
  accountId  Int      @map("account_id")
  account    Account  @relation(fields: [accountId], references: [id])
  status     Status   @default(ACTIVE)
  @@map("crm_customers")
  @@index([accountId])
}

enum Status {
  ACTIVE
  CLOSED
}
`);
  it('maps models to tables and scalar fields (incl. @map and scalar lists) to columns at schema confidence', () => {
    expect(sym(r, 'account')).toMatchObject({ kind: 'table' });
    expect(sym(r, 'crm_customers')).toMatchObject({ kind: 'table' });
    expect(sym(r, 'Customer')).toMatchObject({ kind: 'class' });
    expect(edge(r, 'file:prisma/schema.prisma', 'DEFINES', 'table:crm_customers')?.confidence).toBeGreaterThan(0.9);
    for (const c of ['account.id', 'account.email', 'account.tags', 'crm_customers.account_id', 'crm_customers.status']) {
      expect(sym(r, c), c).toMatchObject({ kind: 'column' });
    }
    expect(sym(r, 'Status')).toMatchObject({ kind: 'type' });
    expectHeuristic(r);
  });
  it('turns @relation(fields, references) into a foreign key on the mapped column, and skips relation lists', () => {
    expect(edge(r, 'column:crm_customers.account_id', 'REFERENCES', 'column:account.id')).toBeDefined();
    expect(r.symbols.some((x) => x.name === 'account.customers' || x.name === 'crm_customers.account')).toBe(false);
    expect(r.symbols.some((x) => x.name.includes('@@'))).toBe(false);
  });
});

describe('Ruby / ActiveRecord extractor', () => {
  const schema = ruby.extract('db/schema.rb', `
ActiveRecord::Schema[7.1].define(version: 2026_11_01_000000) do
  create_table "accounts", force: :cascade do |t|
    t.string "email", null: false # login
    t.timestamps
  end

  create_table "orders", force: :cascade do |t|
    t.references "account", null: false, foreign_key: true
    t.references "commentable", polymorphic: true
    t.bigint "buyer_id"
    t.index ["buyer_id"], name: "index_orders_on_buyer_id"
  end

  create_table "settings", id: false do |t|
    t.string "key"
  end

  add_foreign_key "orders", "accounts", column: "buyer_id"
end
`);
  it('reads create_table / t.<type> / t.references / t.timestamps like DDL, with the implicit id', () => {
    expect(sym(schema, 'accounts')).toMatchObject({ kind: 'table' });
    for (const c of ['accounts.id', 'accounts.email', 'accounts.created_at', 'accounts.updated_at', 'orders.account_id', 'orders.commentable_id', 'orders.commentable_type', 'orders.buyer_id']) {
      expect(sym(schema, c), c).toMatchObject({ kind: 'column' });
    }
    expect(sym(schema, 'settings.id')).toBeUndefined();
    expect(sym(schema, 'orders.index')).toBeUndefined();
    expect(edge(schema, 'table:orders', 'DEFINES', 'column:orders.account_id')?.confidence).toBeGreaterThan(0.9);
  });
  it('turns foreign_key: true and add_foreign_key into REFERENCES edges', () => {
    expect(edge(schema, 'column:orders.account_id', 'REFERENCES', 'column:accounts.id')).toBeDefined();
    expect(edge(schema, 'column:orders.buyer_id', 'REFERENCES', 'column:accounts.id')).toBeDefined();
    expect(edge(schema, 'column:orders.commentable_id', 'REFERENCES', 'column:commentables.id')).toBeUndefined();
  });
  it('marks migrations with MIGRATES_TO', () => {
    const mig = ruby.extract('db/migrate/20261101_add_status.rb', `
class AddStatusToOrders < ActiveRecord::Migration[7.1]
  def change
    add_column :orders, :status, :string
    add_reference :orders, :account, foreign_key: { to_table: :accounts }
  end
end
`);
    expect(edge(mig, 'file:db/migrate/20261101_add_status.rb', 'MIGRATES_TO', 'column:orders.status')).toBeDefined();
    expect(edge(mig, 'column:orders.account_id', 'REFERENCES', 'column:accounts.id')).toBeDefined();
  });
  it('maps models to default or explicit tables and belongs_to to foreign-key columns at ORM confidence', () => {
    const m = ruby.extract('app/models/order.rb', `
class Order < ApplicationRecord
  belongs_to :account
  belongs_to :buyer, class_name: "Account", foreign_key: "buyer_id"

  def total=(value)
    @total = value
  end

  def paid? = status == "paid"

  def self.recent
    where(created_at: 1.week.ago..)
  end
end

class LineItem < ApplicationRecord
  self.table_name = "order_lines"
end
`);
    expect(edge(m, 'symbol:app/models/order.rb#Order', 'READS', 'table:orders')?.confidence).toBeLessThanOrEqual(0.6);
    expect(edge(m, 'symbol:app/models/order.rb#Order', 'READS', 'column:orders.account_id')).toBeDefined();
    expect(edge(m, 'column:orders.account_id', 'REFERENCES', 'table:accounts')).toBeDefined();
    expect(edge(m, 'column:orders.buyer_id', 'REFERENCES', 'table:accounts')).toBeDefined();
    expect(edge(m, 'symbol:app/models/order.rb#LineItem', 'READS', 'table:order_lines')).toBeDefined();
    // Setter and endless defs must not close the class early.
    expect(sym(m, 'Order')).toMatchObject({ kind: 'class', lineStart: 2, lineEnd: 15 });
    expect(m.symbols.map((x) => x.name)).toEqual(expect.arrayContaining(['Order#total=', 'Order#paid?', 'Order.recent']));
    expectHeuristic(m);
  });
  it('pluralises and singularises like Rails for common cases', () => {
    expect(['Account', 'OrderItem', 'Category', 'Box', 'Status', 'HTTPLog'].map(ruby.tableize)).toEqual(['accounts', 'order_items', 'categories', 'boxes', 'statuses', 'http_logs']);
    expect(['accounts', 'categories', 'boxes', 'address'].map(ruby.singularize)).toEqual(['account', 'category', 'box', 'address']);
  });
  it('ignores comments and =begin blocks', () => {
    const c = ruby.extract('db/schema.rb', [
      '=begin', 'create_table "ghost" do |t|', '=end', '# create_table "ghost2"',
      'create_table "real" do |t|', '  t.string "name" # t.string "fake"', 'end', '',
    ].join('\n'));
    expect(c.symbols.map((x) => x.name).sort()).toEqual(['real', 'real.id', 'real.name']);
  });
});

describe('TypeORM entities in the TS extractor', () => {
  const r = ts.extract('src/entities/customer.ts', `
import { Entity, Column, PrimaryGeneratedColumn, ManyToOne, OneToMany, JoinColumn, OneToOne } from 'typeorm';

@Entity({ name: 'crm_customers' })
export class Customer {
  @PrimaryGeneratedColumn() id!: number;

  @Column({
    type: 'varchar',
    name: 'email_address',
  })
  email!: string;

  @Column('int')
  accountId!: number;

  @ManyToOne(() => Account, (a) => a.customers)
  @JoinColumn({ name: 'account_id' })
  account!: Account;

  @ManyToOne(() => SalesRep)
  rep?: SalesRep;

  @OneToMany(() => Order, (o) => o.customer)
  orders!: Order[];

  @OneToOne(() => Profile)
  profile!: Profile;

  displayName(): string { return this.email; }
}

@Entity()
export class OrderItem {
  @PrimaryGeneratedColumn('uuid') id!: string;
}
`);
  it('maps entities to tables (explicit name or snake_case class) and columns (name option or property)', () => {
    expect(edge(r, 'symbol:src/entities/customer.ts#Customer', 'READS', 'table:crm_customers')?.confidence).toBeLessThanOrEqual(0.6);
    for (const c of ['id', 'email_address', 'accountid', 'account_id', 'repid']) {
      expect(edge(r, 'symbol:src/entities/customer.ts#Customer', 'READS', `column:crm_customers.${c}`), c).toBeDefined();
    }
    expect(edge(r, 'symbol:src/entities/customer.ts#OrderItem', 'READS', 'table:order_item')).toBeDefined();
    expect(edge(r, 'symbol:src/entities/customer.ts#OrderItem', 'READS', 'column:order_item.id')).toBeDefined();
  });
  it('emits foreign keys only for owning relations', () => {
    expect(edge(r, 'column:crm_customers.account_id', 'REFERENCES', 'table:account')).toBeDefined();
    expect(edge(r, 'column:crm_customers.repid', 'REFERENCES', 'table:sales_rep')).toBeDefined();
    expect(r.edges.some((e) => e.dst.includes('crm_customers.orders') || e.dst.includes('crm_customers.profile'))).toBe(false);
    expect(r.edges.some((e) => e.dst === 'column:crm_customers.type' || e.dst === 'column:crm_customers.name')).toBe(false);
    expectHeuristic(r);
  });
  it('leaves files without @Entity untouched', () => {
    const plain = ts.extract('src/x.ts', 'export class Customer {\n  email!: string;\n}\n');
    expect(plain.edges.some((e) => e.rel === 'READS')).toBe(false);
  });
});

describe('ORM extractor review regressions', () => {
  it('singularises and pluralises like ActiveSupport (incl. -ses words, irregulars, uncountables)', () => {
    expect(['courses', 'responses', 'horses', 'cases', 'purchases', 'licenses', 'statuses', 'addresses', 'people', 'children', 'categories', 'boxes', 'analyses', 'news', 'databases', 'quizzes'].map(ruby.singularize))
      .toEqual(['course', 'response', 'horse', 'case', 'purchase', 'license', 'status', 'address', 'person', 'child', 'category', 'box', 'analysis', 'news', 'database', 'quiz']);
    expect(['Person', 'Child', 'Analysis', 'Information', 'News', 'Quiz', 'Status', 'Mouse', 'LineItem'].map(ruby.tableize))
      .toEqual(['people', 'children', 'analyses', 'information', 'news', 'quizzes', 'statuses', 'mice', 'line_items']);
    const fk = ruby.extract('db/schema.rb', 'ActiveRecord::Schema.define do\n  add_foreign_key "enrollments", "courses"\nend\n');
    expect(edge(fk, 'column:enrollments.course_id', 'REFERENCES', 'column:courses.id')).toBeDefined();
  });

  it('does not let one-line classes/modules or class << self corrupt later names', () => {
    const r = ruby.extract('app/errors.rb', [
      'module Errors', '  class NotFound < StandardError; end', '  class Invalid < StandardError; end', 'end', '',
      'class Later', '  class << self', '    def build', '      new', '    end', '  end', '', '  def run', '  end', 'end', '',
    ].join('\n'));
    expect(r.symbols.map((x) => x.name)).toEqual(['Errors', 'Errors::NotFound', 'Errors::Invalid', 'Later', 'Later.build', 'Later#run']);
    expect(sym(r, 'Errors')).toMatchObject({ lineStart: 1, lineEnd: 4 });
  });

  it('skips abstract base classes and polymorphic targets; handles foreign_key option hashes and composite keys', () => {
    const m = ruby.extract('app/models/application_record.rb', [
      'class ApplicationRecord < ActiveRecord::Base', '  primary_abstract_class', 'end',
      'class Base < ApplicationRecord', '  self.abstract_class = true', 'end',
      'class Comment < ApplicationRecord', '  belongs_to :commentable, polymorphic: true', 'end', '',
    ].join('\n'));
    expect(m.edges.some((e) => e.dst === 'table:application_records' || e.dst === 'table:bases')).toBe(false);
    expect(edge(m, 'symbol:app/models/application_record.rb#Comment', 'READS', 'column:comments.commentable_id')).toBeDefined();
    expect(m.edges.some((e) => e.rel === 'REFERENCES')).toBe(false);
    const s = ruby.extract('db/schema.rb', [
      'ActiveRecord::Schema.define do', '  create_table "orders" do |t|', '    t.references "account", foreign_key: { on_delete: :cascade }', '  end',
      '  create_table "memberships", primary_key: [:user_id, :group_id] do |t|', '    t.bigint "user_id"', '  end', 'end', '',
    ].join('\n'));
    expect(edge(s, 'column:orders.account_id', 'REFERENCES', 'column:accounts.id')).toBeDefined();
    expect(sym(s, 'memberships.id')).toBeUndefined();
    expect(sym(s, 'memberships.user_id')).toBeDefined();
  });

  it('records remove/rename/change_column in migrations, recognises Rails 8 multi-db paths, ignores heredoc bodies', () => {
    const mig = ruby.extract('db/queue_migrate/20261101_cleanup.rb', [
      'class Cleanup < ActiveRecord::Migration[8.0]', '  def change', '    remove_column :users, :legacy_flag, :boolean',
      '    rename_column :users, :nick, :handle', '    execute <<~SQL', '      def phantom', '    SQL', '  end', 'end', '',
    ].join('\n'));
    const f = 'file:db/queue_migrate/20261101_cleanup.rb';
    expect(edge(mig, f, 'MIGRATES_TO', 'column:users.legacy_flag')).toBeDefined();
    expect(edge(mig, f, 'MIGRATES_TO', 'column:users.nick')).toBeDefined();
    expect(sym(mig, 'users.handle')).toMatchObject({ kind: 'column' });
    expect(mig.symbols.some((x) => x.name.includes('phantom'))).toBe(false);
    const q = ruby.extract('db/queue_schema.rb', 'ActiveRecord::Schema.define do\n  create_table "jobs" do |t|\n    t.string "queue_name"\n  end\nend\n');
    expect(sym(q, 'jobs.queue_name')).toMatchObject({ kind: 'column' });
  });

  it('TypeORM: legacy `type =>` and string targets, balanced column args, join column from referencedColumnName, same-file entity tables', () => {
    const r = ts.extract('src/post.entity.ts', [
      "@Entity('blog_posts')", 'export class Post {',
      "  @Column({ type: 'timestamp', default: () => 'now()', name: 'updated_on' })", '  updatedAt!: Date;',
      '  @ManyToOne(type => User)', '  author!: User;',
      "  @ManyToOne('Team')", '  team!: Team;',
      "  @ManyToOne(() => Org) @JoinColumn({ referencedColumnName: 'code' })", '  org!: Org;',
      '  @Column(() => Address)', '  address!: Address;',
      "  @ApiProperty({ example: '((' })", "  @Column()", '  title!: string;',
      '}', '', "@Entity('organisations')", 'export class Org {', '  @PrimaryColumn() code!: string;', '}', '',
    ].join('\n'));
    const P = 'symbol:src/post.entity.ts#Post';
    expect(edge(r, P, 'READS', 'column:blog_posts.updated_on')).toBeDefined();
    expect(edge(r, 'column:blog_posts.authorid', 'REFERENCES', 'table:user')).toBeDefined();
    expect(edge(r, 'column:blog_posts.teamid', 'REFERENCES', 'table:team')).toBeDefined();
    expect(edge(r, 'column:blog_posts.orgcode', 'REFERENCES', 'column:organisations.code')).toBeDefined();
    expect(edge(r, P, 'READS', 'column:blog_posts.title')).toBeDefined();
    expect(r.edges.some((e) => e.dst === 'table:type' || e.dst === 'column:blog_posts.updated' || e.dst === 'column:blog_posts.address')).toBe(false);
  });

  it('Prisma: references resolve through the target\'s @map; cross-file model types are relations, not columns', () => {
    const r = prisma.extract('prisma/schema/post.prisma', [
      'model Post {', '  id       Int    @id', '  authorId Int    @map("author_id")', '  author   User   @relation(fields: [authorId], references: [id])',
      '  editor   Editor?', '  geom     Unsupported("geometry")?', '  status   Status', '}',
      'model User {', '  id Int @id @map("user_id")', '}',
      'enum Status {', '  DRAFT', '}', '',
    ].join('\n'));
    expect(edge(r, 'column:post.author_id', 'REFERENCES', 'column:user.user_id')).toBeDefined();
    expect(sym(r, 'post.editor')).toBeUndefined();
    expect(sym(r, 'post.geom')).toMatchObject({ kind: 'column' });
    expect(sym(r, 'post.status')).toMatchObject({ kind: 'column' });
  });
});

describe('ORM extractor re-review regressions', () => {
  it('Ruby: left shifts and stray << never blank the file; lowercase heredocs; trailing-; one-liners; irregular suffixes', () => {
    const r = ruby.extract('app/flags.rb', [
      'class Flags', '  READ = 1<<READ_BIT', '  NOTE = "<<EOS"', '  def a', '    x = <<~sql', '      def phantom', '    sql', '  end', 'end',
      'module E', '  class A < StandardError; end;', '  class B < StandardError; end', 'end', 'def tail', 'end', '',
    ].join('\n'));
    expect(r.symbols.map((x) => x.name)).toEqual(['Flags', 'Flags#a', 'E', 'E::A', 'E::B', 'tail']);
    expect(['Woman', 'Salesperson', 'Chairman'].map(ruby.tableize)).toEqual(['women', 'salespeople', 'chairmen']);
    expect(ruby.singularize('salespeople')).toBe('salesperson');
  });
  it('TypeORM: namespaced targets, camelCase join columns, legacy embedded columns', () => {
    const r = ts.extract('src/a.entity.ts', [
      '@Entity()', 'export class Post {',
      "  @ManyToOne(() => Models.Team) team!: Models.Team;",
      "  @ManyToOne(() => User) @JoinColumn({ referencedColumnName: 'user_uuid' }) author!: User;",
      '  @Column(type => Address) address!: Address;', '}', '',
    ].join('\n'));
    expect(edge(r, 'column:post.teamid', 'REFERENCES', 'table:team')).toBeDefined();
    expect(edge(r, 'column:post.authoruseruuid', 'REFERENCES', 'column:user.user_uuid')).toBeDefined();
    expect(r.edges.some((e) => e.dst === 'table:models' || e.dst === 'column:post.address')).toBe(false);
  });
  it('Prisma: relations to models from other files are kept at ORM confidence', () => {
    const r = prisma.extract('prisma/schema/post.prisma', 'model Post {\n  id Int @id\n  authorId Int\n  author User @relation(fields: [authorId], references: [id])\n}\n');
    expect(edge(r, 'column:post.authorid', 'REFERENCES', 'column:user.id')?.confidence).toBeLessThanOrEqual(0.6);
  });
});

describe('JPA / Hibernate entities in the JVM extractor', () => {
  const S = (rel: string, cls: string) => `symbol:${rel}#${cls}`;
  it('Java: tables, columns (explicit, implicit snake_case, multi-line), owning relations; skips non-columns', () => {
    const rel = 'src/main/java/app/Order.java';
    const r = jvm.extract(rel, [
      'package app;', 'import jakarta.persistence.*;', '',
      '@Entity', '@Table(name = "shop_orders", schema = "sales")', 'public class Order {',
      '  @Id @GeneratedValue private Long id;',
      '  @Column(', '    name = "total_cents",', '    nullable = false)', '  private long totalCents;',
      '  private String createdBy;',
      '  @ManyToOne(fetch = FetchType.LAZY)', '  @JoinColumn(name = "customer_ref")', '  private Customer customer;',
      '  @ManyToOne private SalesRep salesRep;',
      '  @OneToMany(mappedBy = "order") private List<LineItem> items;',
      '  @Transient private String cache;',
      '  private static final long serialVersionUID = 1L;',
      '  public long getTotalCents() { return totalCents; }',
      '}', '',
      'class NotAnEntity { private String x; }', '',
    ].join('\n'));
    const O = S(rel, 'Order');
    expect(edge(r, O, 'READS', 'table:shop_orders')?.confidence).toBeLessThanOrEqual(0.6);
    for (const c of ['id', 'total_cents', 'created_by', 'customer_ref', 'sales_rep_id']) expect(edge(r, O, 'READS', `column:shop_orders.${c}`), c).toBeDefined();
    expect(edge(r, 'column:shop_orders.customer_ref', 'REFERENCES', 'table:customer')).toBeDefined();
    expect(edge(r, 'column:shop_orders.sales_rep_id', 'REFERENCES', 'table:sales_rep')).toBeDefined();
    const cols = r.edges.filter((e) => e.src === O && e.dst.startsWith('column:')).map((e) => e.dst);
    expect(cols.some((c) => /items|cache|serial|get_total/.test(c))).toBe(false);
    expect(r.edges.some((e) => e.src === S(rel, 'NotAnEntity') && e.rel === 'READS')).toBe(false);
    expect(sym(r, 'Order.getTotalCents')).toMatchObject({ kind: 'method' });
    expectHeuristic(r);
  });

  it('Kotlin: primary-constructor and body properties, use-site targets, inverse sides skipped', () => {
    const rel = 'src/main/kotlin/app/Customer.kt';
    const r = jvm.extract(rel, [
      'package app', 'import javax.persistence.*', '',
      '@Entity', '@Table(name = "crm_customers")', 'class Customer(',
      '    @Id @GeneratedValue val id: Long? = null,',
      '    @field:Column(name = "email_address") val email: String,',
      '    @ManyToOne @JoinColumn(name = "account_id") val account: Account,',
      ') {',
      '    var nickName: String? = null',
      '    @Transient var cache: String? = null',
      '    @OneToMany(mappedBy = "customer") val orders: List<Order> = emptyList()',
      '    @OneToOne(mappedBy = "customer") val profile: Profile? = null',
      '    fun display() = email',
      '}', '',
    ].join('\n'));
    const C = S(rel, 'Customer');
    for (const c of ['id', 'email_address', 'account_id', 'nick_name']) expect(edge(r, C, 'READS', `column:crm_customers.${c}`), c).toBeDefined();
    expect(edge(r, 'column:crm_customers.account_id', 'REFERENCES', 'table:account')).toBeDefined();
    const cols = r.edges.filter((e) => e.src === C && e.dst.startsWith('column:')).map((e) => e.dst);
    expect(cols.some((c) => /cache|orders|profile|display/.test(c))).toBe(false);
  });

  it('uses same-file entity tables and referencedColumnName for foreign keys', () => {
    const rel = 'src/main/java/app/Model.java';
    const r = jvm.extract(rel, [
      '@Entity @Table(name = "orgs") class Org { @Id private String code; }',
      '@Entity class Team {',
      '  @ManyToOne @JoinColumn(referencedColumnName = "code") private Org org;',
      '}', '',
    ].join('\n'));
    expect(edge(r, 'column:team.org_code', 'REFERENCES', 'column:orgs.code')).toBeDefined();
  });
});

describe('JPA review regressions', () => {
  const cols = (r: ExtractResult, src: string) => r.edges.filter((e) => e.src === src && e.rel === 'READS' && e.dst.startsWith('column:')).map((e) => e.dst).sort();
  it('ignores statements in method bodies, nested classes and companion objects', () => {
    const j = jvm.extract('src/A.java', [
      '@Entity', 'public class Person {', '  @Id private Long id;', '  private String name;',
      '  public boolean equals(Object o) {', '    String tmp = "x";', '    return false;', '  }',
      '  public static class Addr {', '    private String street;', '  }', '}', '',
    ].join('\n'));
    expect(cols(j, 'symbol:src/A.java#Person')).toEqual(['column:person.id', 'column:person.name']);
    const k = jvm.extract('src/A.kt', [
      '@Entity', 'class A(@Id val id: Long) {', '  var active = true',
      '  fun total(): Int {', '    val sum: Int = 1', '    return sum', '  }',
      '  val fullName: String get() = "x"',
      '  companion object {', '    val log: String = "l"', '  }', '}', '',
    ].join('\n'));
    expect(cols(k, 'symbol:src/A.kt#A')).toEqual(['column:a.active', 'column:a.id']);
  });

  it('a Kotlin entity without a body does not take the next class\'s properties', () => {
    const k = jvm.extract('src/B.kt', ['@Entity', 'class A(@Id val id: Long)', '', 'class B {', '  val foo: String = ""', '}', ''].join('\n'));
    expect(cols(k, 'symbol:src/B.kt#A')).toEqual(['column:a.id']);
  });

  it('reads only top-level name arguments, never those of nested annotations', () => {
    const j = jvm.extract('src/C.java', [
      '@Entity', '@Table(indexes = @Index(name = "idx_email", columnList = "email"))', 'class Account { @Id private Long id; }',
      '@Entity', '@Table(uniqueConstraints = @UniqueConstraint(name = "uk_x", columnNames = "a"), name = "accts")', 'class Acct {', '  @Id private Long id;',
      '  @ManyToOne @JoinColumn(foreignKey = @ForeignKey(name = "fk_line_order")) private Account owner;', '}', '',
    ].join('\n'));
    expect(edge(j, 'symbol:src/C.java#Account', 'READS', 'table:account')).toBeDefined();
    expect(edge(j, 'symbol:src/C.java#Acct', 'READS', 'table:accts')).toBeDefined();
    expect(edge(j, 'symbol:src/C.java#Acct', 'READS', 'column:accts.owner_id')).toBeDefined();
    expect(j.edges.some((e) => /idx_email|uk_x|fk_line_order/.test(e.dst))).toBe(false);
  });

  it('keeps multi-line class annotations, in any order', () => {
    const j = jvm.extract('src/D.java', ['@Entity', '@Table(', '    name = "shop_orders")', 'public class Order {', '  @Id private Long id;', '}', '',
      '@Table(', '  name = "carts"', ')', '@Entity', 'class Cart { @Id private Long id; }', ''].join('\n'));
    expect(edge(j, 'symbol:src/D.java#Order', 'READS', 'table:shop_orders')).toBeDefined();
    expect(edge(j, 'symbol:src/D.java#Cart', 'READS', 'table:carts')).toBeDefined();
    expect(edge(j, 'symbol:src/D.java#Cart', 'READS', 'column:carts.id')).toBeDefined();
  });

  it('applies @Entity(name), Spring\'s physical naming to explicit names, SINGLE_TABLE inheritance and the target @Id', () => {
    const j = jvm.extract('src/E.java', [
      '@Entity(name = "Customer") class CustomerEntity { @Id private Long id; }',
      '@Entity @Table(name = "ShopOrders") class Order { @Id private Long id; }',
      '@Entity class Animal { @Id private Long id; }',
      '@Entity class Dog extends Animal { private String breed; }',
      '@Entity @Inheritance(strategy = InheritanceType.JOINED) class Vehicle { @Id private Long id; }',
      '@Entity class Car extends Vehicle { private int doors; }',
      '@Entity class Org { @Id private String code; }',
      '@Entity class Team {', '  @Id private Long id;', '  @ManyToOne @JoinColumn private Org org;', '  @ManyToOne private Org parent;', '}',
      '@Entity class Note {', '  @Id private Long id;', '  @Column(columnDefinition = "text default \'(\'") private String body;', '  private String title;', '}', '',
    ].join('\n'));
    expect(edge(j, 'symbol:src/E.java#CustomerEntity', 'READS', 'table:customer')).toBeDefined();
    expect(edge(j, 'symbol:src/E.java#Order', 'READS', 'table:shop_orders')).toBeDefined();
    expect(edge(j, 'symbol:src/E.java#Dog', 'READS', 'column:animal.breed')).toBeDefined();
    expect(edge(j, 'symbol:src/E.java#Car', 'READS', 'column:car.doors')).toBeDefined();
    expect(edge(j, 'column:team.org_code', 'REFERENCES', 'column:org.code')).toBeDefined();
    expect(edge(j, 'column:team.parent_code', 'REFERENCES', 'column:org.code')).toBeDefined();
    expect(cols(j, 'symbol:src/E.java#Note')).toEqual(['column:note.body', 'column:note.id', 'column:note.title']);
  });
});

describe('PHP extractor (Laravel, Eloquent, Doctrine)', () => {
  it('extracts namespaced classes, methods, functions, imports and Laravel routes; ignores # comments', () => {
    const r = php.extract('app/Http/Controllers/OrderController.php', [
      '<?php', 'namespace App\\Http\\Controllers;', 'use App\\Models\\Order;', 'use Illuminate\\Http\\Request as Req;',
      '# class Ghost {}', 'final class OrderController extends Controller implements HasMiddleware, Countable', '{',
      '    public function index(Req $r) { return Order::all(); }', '    private static function helper(): void {}', '}',
      'function topLevel() {}', "Route::get('/orders/{id}', [OrderController::class, 'show']);", "Route::match(['get', 'post'], 'search', fn () => 1);", '',
    ].join('\n'));
    expect(sym(r, 'App\\Http\\Controllers\\OrderController')).toMatchObject({ kind: 'class', lineStart: 6, lineEnd: 10 });
    expect(sym(r, 'App\\Http\\Controllers\\OrderController::index')).toMatchObject({ kind: 'method', exported: true });
    expect(sym(r, 'App\\Http\\Controllers\\OrderController::helper')).toMatchObject({ exported: false });
    expect(sym(r, 'App\\Http\\Controllers\\topLevel')).toMatchObject({ kind: 'function' });
    expect(r.symbols.some((x) => x.name.includes('Ghost'))).toBe(false);
    expect(edge(r, 'file:app/Http/Controllers/OrderController.php', 'IMPORTS', 'module:App.Models.Order')).toBeDefined();
    expect(edge(r, 'symbol:app/Http/Controllers/OrderController.php#App\\Http\\Controllers\\OrderController', 'IMPLEMENTS', 'symbol:?#Countable')).toBeDefined();
    expect(sym(r, 'GET /orders/{id}')).toMatchObject({ kind: 'endpoint' });
    expect(sym(r, 'ANY /search')).toMatchObject({ kind: 'endpoint' });
  });

  it('reads Laravel migrations like DDL: columns, foreign keys, drops and renames', () => {
    const rel = 'database/migrations/2026_11_01_000000_create_orders_table.php';
    const r = php.extract(rel, [
      '<?php', 'return new class extends Migration {', '    public function up(): void', '    {',
      "        Schema::create('orders', function (Blueprint $table) {", '            $table->id();',
      "            $table->foreignId('account_id')->constrained()->cascadeOnDelete();", "            $table->foreignId('buyer_id')->constrained('users');",
      "            $table->unsignedBigInteger('team_ref');", "            $table->foreign('team_ref')->references('code')->on('teams');",
      "            $table->string('status', 20)->default('open');", "            $table->morphs('commentable');", '            $table->timestamps();',
      "            $table->index(['status']);", '        });',
      "        Schema::table('users', function (Blueprint $table) {", "            $table->dropColumn(['legacy_flag', 'nick']);",
      "            $table->renameColumn('mail', 'email');", "            $table->string('name', 100)->change();", '        });', '    }', '};', '',
    ].join('\n'));
    const f = `file:${rel}`;
    expect(sym(r, 'orders')).toMatchObject({ kind: 'table' });
    for (const c of ['id', 'account_id', 'buyer_id', 'team_ref', 'status', 'commentable_id', 'commentable_type', 'created_at', 'updated_at']) {
      expect(sym(r, `orders.${c}`), c).toMatchObject({ kind: 'column' });
    }
    expect(edge(r, 'column:orders.account_id', 'REFERENCES', 'column:accounts.id')).toBeDefined();
    expect(edge(r, 'column:orders.buyer_id', 'REFERENCES', 'column:users.id')).toBeDefined();
    expect(edge(r, 'column:orders.team_ref', 'REFERENCES', 'column:teams.code')).toBeDefined();
    for (const c of ['legacy_flag', 'nick', 'mail', 'name']) expect(edge(r, f, 'MIGRATES_TO', `column:users.${c}`), c).toBeDefined();
    expect(sym(r, 'users.email')).toMatchObject({ kind: 'column' });
    expect(sym(r, 'users.name')).toBeUndefined();
    expect(r.symbols.some((x) => x.name === 'orders.status' && x.kind !== 'column')).toBe(false);
    expect(r.symbols.some((x) => /\.(index|change)$/.test(x.name))).toBe(false);
  });

  it('maps Eloquent models: default and explicit tables, $fillable, belongsTo', () => {
    const r = php.extract('app/Models/OrderItem.php', [
      '<?php', 'namespace App\\Models;', 'class OrderItem extends Model', '{',
      "    protected $fillable = [", "        'quantity',", "        'price_cents',", '    ];',
      '    public function order() { return $this->belongsTo(Order::class); }',
      "    public function buyer() { return $this->belongsTo(User::class, 'buyer_ref'); }", '}',
      'class Category extends Model { protected $table = \'shop_categories\'; }', '',
    ].join('\n'));
    const S = 'symbol:app/Models/OrderItem.php#App\\Models\\OrderItem';
    expect(edge(r, S, 'READS', 'table:order_items')?.confidence).toBeLessThanOrEqual(0.6);
    for (const c of ['quantity', 'price_cents', 'order_id', 'buyer_ref']) expect(edge(r, S, 'READS', `column:order_items.${c}`), c).toBeDefined();
    expect(edge(r, 'column:order_items.order_id', 'REFERENCES', 'table:orders')).toBeDefined();
    expect(edge(r, 'column:order_items.buyer_ref', 'REFERENCES', 'table:users')).toBeDefined();
    expect(edge(r, 'symbol:app/Models/OrderItem.php#App\\Models\\Category', 'READS', 'table:shop_categories')).toBeDefined();
  });

  it('maps Doctrine attribute entities; unmapped properties and inverse sides are not columns', () => {
    const r = php.extract('src/Entity/Order.php', [
      '<?php', 'namespace App\\Entity;', 'use Doctrine\\ORM\\Mapping as ORM;',
      '#[ORM\\Entity(repositoryClass: OrderRepository::class)]', "#[ORM\\Table(name: 'shop_orders')]", 'class Order', '{',
      '    #[ORM\\Id]', '    #[ORM\\GeneratedValue]', '    #[ORM\\Column]', '    private ?int $id = null;',
      "    #[ORM\\Column(name: 'total_cents', type: 'integer')]", '    private int $totalCents = 0;',
      '    #[ORM\\Column]', '    private ?string $createdBy = null;',
      '    #[ORM\\ManyToOne(targetEntity: Customer::class, inversedBy: \'orders\')]', "    #[ORM\\JoinColumn(name: 'customer_ref', referencedColumnName: 'id')]", '    private ?Customer $customer = null;',
      '    #[ORM\\ManyToOne]', '    private ?SalesRep $salesRep = null;',
      "    #[ORM\\OneToMany(mappedBy: 'order', targetEntity: LineItem::class)]", '    private Collection $items;',
      '    private array $cache = [];', '    public function getId(): ?int { return $this->id; }', '}', '',
    ].join('\n'));
    const S = 'symbol:src/Entity/Order.php#App\\Entity\\Order';
    expect(edge(r, S, 'READS', 'table:shop_orders')).toBeDefined();
    const cols = r.edges.filter((e) => e.src === S && e.dst.startsWith('column:')).map((e) => e.dst).sort();
    expect(cols).toEqual(['column:shop_orders.created_by', 'column:shop_orders.customer_ref', 'column:shop_orders.id', 'column:shop_orders.sales_rep_id', 'column:shop_orders.total_cents']);
    expect(edge(r, 'column:shop_orders.customer_ref', 'REFERENCES', 'column:customer.id')).toBeDefined();
    expect(edge(r, 'column:shop_orders.sales_rep_id', 'REFERENCES', 'column:sales_rep.id')).toBeDefined();
    expectHeuristic(r);
  });
});

describe('PHP review regressions', () => {
  const colsOf = (r: ExtractResult, prefix: string) => r.symbols.filter((s) => s.kind === 'column' && s.name.startsWith(prefix)).map((s) => s.name).sort();

  it('only column-type Blueprint calls define columns; drops and renames only touch', () => {
    const rel = 'database/migrations/2026_11_02_000000_alter_users.php';
    const r = php.extract(rel, [
      '<?php', 'return new class extends Migration {', '    public function up(): void', '    {',
      "        Schema::table('users', function (Blueprint $table) {",
      "            $table->after('email', function (Blueprint $table) { $table->string('addr'); });",
      "            $table->renameIndex('a_idx', 'b_idx');", "            $table->rename('members');",
      "            $table->dropMorphs('taggable');", "            $table->dropConstrainedForeignId('z_id');",
      "            $table->dropSpatialIndex('geo_idx');", "            $table->dropFullText('body_ft');",
      "            $table->ulidMorphs('owner');", "            $table->dropColumn('r', 's');", "            $table->uuid();",
      '        });', '    }', '};', '',
    ].join('\n'));
    const f = `file:${rel}`;
    expect(colsOf(r, 'users.')).toEqual(['users.addr', 'users.owner_id', 'users.owner_type', 'users.uuid']);
    for (const c of ['taggable_id', 'taggable_type', 'z_id', 'r', 's']) expect(edge(r, f, 'MIGRATES_TO', `column:users.${c}`), c).toBeDefined();
    // Anonymous migration methods are not global functions.
    expect(r.symbols.filter((s) => s.kind === 'function')).toEqual([]);
  });

  it('reads constrained() named/positional arguments and multi-line chains', () => {
    const r = php.extract('database/migrations/2026_11_03_000000_create_posts.php', [
      '<?php', "Schema::connection('tenant')->create('posts', function (Blueprint $table) {",
      "    $table->foreignId('category_id')->constrained(table: 'cats');",
      "    $table->foreignId('owner_id')->constrained('people', 'uid');",
      "    $table->foreignId('editor_id')", "          ->constrained(column: 'uid');",
      "    $table->unsignedBigInteger('x_ref');", "    $table->foreign('x_ref')", "          ->references('code')", "          ->on('xs');",
      '});', '',
    ].join('\n'));
    expect(sym(r, 'posts')).toMatchObject({ kind: 'table' });
    expect(edge(r, 'column:posts.category_id', 'REFERENCES', 'column:cats.id')).toBeDefined();
    expect(edge(r, 'column:posts.owner_id', 'REFERENCES', 'column:people.uid')).toBeDefined();
    expect(edge(r, 'column:posts.editor_id', 'REFERENCES', 'column:editor_ids.uid')).toBeDefined();
    expect(edge(r, 'column:posts.x_ref', 'REFERENCES', 'column:xs.code')).toBeDefined();
    expect(r.edges.some((e) => e.dst === 'column:categories.id' || e.dst === 'column:people.id')).toBe(false);
  });

  it('maps only returned belongsTo relations, named foreign keys, self::class and bounded $fillable', () => {
    const r = php.extract('app/Models/Invoice.php', [
      '<?php', 'namespace App\\Models;', 'use Illuminate\\Database\\Eloquent\\Model;',
      'abstract class BaseModel extends Model {}', 'class Invoice extends BaseModel {}',
      'class Bill extends Model', '{',
      "    protected $fillable = array('number', 'amount'), $hidden = ['password'];",
      "    public function legacy() { return 'not_a_column'; }",
      '    public function scopeForAccount($q) { $rel = $this->belongsTo(Account::class); return $q; }',
      "    public function owner() { return $this->belongsTo(User::class, foreignKey: 'owner_uid'); }",
      '    public function parent()', '    {', '        return $this', '            ->belongsTo(self::class);', '    }', '}', '',
    ].join('\n'));
    const S = 'symbol:app/Models/Invoice.php#App\\Models\\Bill';
    const cols = r.edges.filter((e) => e.src === S && e.dst.startsWith('column:')).map((e) => e.dst).sort();
    expect(cols).toEqual(['column:bills.amount', 'column:bills.number', 'column:bills.owner_uid', 'column:bills.parent_id']);
    expect(edge(r, 'column:bills.parent_id', 'REFERENCES', 'table:bills')).toBeDefined();
    expect(r.edges.some((e) => e.dst === 'table:base_models' || e.dst === 'table:selves')).toBe(false);
  });

  it('keeps Doctrine entities extending User and an unimported User base out of Eloquent', () => {
    const r = php.extract('src/Entity/Admin.php', [
      '<?php', 'namespace App\\Entity;', 'use Doctrine\\ORM\\Mapping as ORM;',
      "#[ORM\\Entity] #[ORM\\Table(name: '`admin_users`')]", 'class Admin extends User', '{',
      '    #[ORM\\Column(type: "string", options: [', "        'comment' => 'level',", '    ])]', '    private string $level;',
      "    #[ORM\\Column(options: ['default' => 0])] private int $rank = 0;",
      "    #[ORM\\ManyToOne(targetEntity: 'App\\Entity\\Region')]", '    private $region;',
      '    #[ORM\\ManyToOne]', '    private Shop|null $shop = null;',
      "    #[ORM\\OneToOne(inversedBy: 'admin')]", '    private ?Profile $profile = null;',
      "    #[ORM\\OneToOne(mappedBy: 'admin')]", '    private ?Badge $badge = null;', '}',
      "#[ORM\\Entity, ORM\\Table('things')] class Thing { #[ORM\\Id, ORM\\Column] private int $id; }",
      'class Member extends User {}', '',
    ].join('\n'));
    const S = 'symbol:src/Entity/Admin.php#App\\Entity\\Admin';
    expect(edge(r, S, 'READS', 'table:admin_users')).toBeDefined();
    const cols = r.edges.filter((e) => e.src === S && e.dst.startsWith('column:')).map((e) => e.dst).sort();
    expect(cols).toEqual(['column:admin_users.level', 'column:admin_users.profile_id', 'column:admin_users.rank', 'column:admin_users.region_id', 'column:admin_users.shop_id']);
    expect(edge(r, 'column:admin_users.region_id', 'REFERENCES', 'column:region.id')).toBeDefined();
    expect(edge(r, 'column:admin_users.shop_id', 'REFERENCES', 'column:shop.id')).toBeDefined();
    expect(r.edges.some((e) => /column:(private|null)\./.test(e.dst) || e.dst === 'table:admins' || e.dst === 'table:members')).toBe(false);
    expect(edge(r, 'symbol:src/Entity/Admin.php#App\\Entity\\Thing', 'READS', 'column:things.id')).toBeDefined();
  });

  it('applies route group prefixes, skips routes in strings and heredocs, and reads same-line attributes', () => {
    const r = php.extract('routes/web.php', [
      '<?php', "Route::prefix('admin')->middleware('auth')->group(function () {", "    Route::get('/dash', [Dash::class, 'show']);",
      "    Route::group(['prefix' => 'reports'], function () { Route::post('run', fn () => 1); });", '});',
      "Route::get('/', fn () => 'Route::get(\"/ghost\")');",
      '$sql = <<<SQL', 'class Fake extends Model {', 'SQL;',
      'class Ctl {', "    #[Route('/x')] public function x() {}", '    public function after() {}', '}', '',
    ].join('\n'));
    expect(r.symbols.filter((s) => s.kind === 'endpoint').map((s) => s.name).sort()).toEqual(['GET /', 'GET /admin/dash', 'POST /admin/reports/run']);
    expect(r.symbols.some((s) => s.name === 'Fake')).toBe(false);
    expect(sym(r, 'Ctl::x')).toMatchObject({ kind: 'method' });
    expect(sym(r, 'Ctl::after')).toMatchObject({ kind: 'method' });
  });

  it('re-review: foreignIdFor targets the model table, group options with nested arrays, empty heredocs', () => {
    const m = php.extract('database/migrations/2026_11_04_000000_create_posts.php', [
      '<?php', "Schema::create('posts', function (Blueprint $table) {",
      "    $table->foreignIdFor(User::class, 'author_id')->constrained();", '});', '',
    ].join('\n'));
    expect(edge(m, 'column:posts.author_id', 'REFERENCES', 'column:users.id')).toBeDefined();
    expect(m.edges.some((e) => e.dst === 'column:authors.id')).toBe(false);
    const r = php.extract('routes/api.php', [
      '<?php', "Route::prefix('api')->group(function () {",
      "    Route::group(['middleware' => ['auth'], 'prefix' => 'v2'], function () { Route::get('b', fn () => 1); });", '});',
      '$x = <<<EOT', 'EOT;', 'class A {', '    public function realOne() {}', '}', '$y = <<<EOT', 'text', 'EOT;', '',
    ].join('\n'));
    expect(sym(r, 'GET /api/v2/b')).toMatchObject({ kind: 'endpoint' });
    expect(sym(r, 'A::realOne')).toMatchObject({ kind: 'method' });
  });

  it('follows Laravel Str::snake and Doctrine underscore naming', () => {
    expect(php.phpSnake('HTMLParser')).toBe('h_t_m_l_parser');
    expect(php.phpSnake('OrderItem')).toBe('order_item');
    expect(php.doctrineSnake('HTMLParser')).toBe('htmlparser');
    expect(php.doctrineSnake('salesRep2Fa')).toBe('sales_rep2_fa');
  });
});
