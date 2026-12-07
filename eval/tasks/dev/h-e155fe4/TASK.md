The PHP extractor (src/knowledge/extractors/php.ts) still gets three Laravel patterns wrong:

1. In a migration, `$table->foreignIdFor(User::class, 'author_id')->constrained();` creates a reference from `posts.author_id` to a table guessed from the column name (`authors.id`). Laravel targets the model's table, so the edge should be `column:posts.author_id REFERENCES column:users.id`, with no reference to `authors`.
2. In routes, `Route::group(['middleware' => ['auth'], 'prefix' => 'v2'], function () { ... })` ignores the `prefix` when a nested array appears before it in the options, so a `Route::get('b', ...)` inside it, itself inside `Route::prefix('api')->group(...)`, is not indexed as the endpoint `GET /api/v2/b`.
3. An empty heredoc (`$x = <<<EOT` followed directly by `EOT;`) is not closed by its own terminator, so everything up to the next heredoc with the same label is blanked. A class defined in between, such as `class A { public function realOne() {} }`, loses its method `A::realOne`.

Expected behaviour: the foreign key points at the model's table, the group prefix applies regardless of the order of options, and code after an empty heredoc is indexed normally.
