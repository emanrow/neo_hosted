'use strict';
// A scratch Postgres for the tests that need a real one: wipe every table the
// migrations create, so each suite starts from an empty, current database.
//
// The table names come from the migrations themselves, so a new table needs
// no edit here. Each suite once carried its own hard-coded list; the day
// widget_tokens arrived with a foreign key on users, a list that did not name
// it failed with "cannot drop ... because other objects depend on them"
// (2BP01) before the first test ran.

const { MIGRATIONS } = require('../lib/db');

const CREATE_TABLE = /CREATE TABLE IF NOT EXISTS\s+(\w+)/g;

/** Every table the migrations create, in the order they are created. */
function migratedTables() {
  const names = [];
  for (const step of MIGRATIONS) {
    for (const match of step.sql.matchAll(CREATE_TABLE)) names.push(match[1]);
  }
  return names;
}

/**
 * Drops every migrated table and the migrations ledger. CASCADE covers the
 * foreign keys whatever order the tables are listed in. Call `db.migrate()`
 * after it, unless the suite is testing `migrate` itself.
 */
async function dropEverything(db) {
  const tables = ['schema_migrations', ...migratedTables()];
  await db.query(`DROP TABLE IF EXISTS ${tables.join(', ')} CASCADE`);
}

/** An empty database with the current schema, in one call. */
async function resetDatabase(db) {
  await dropEverything(db);
  await db.migrate();
}

module.exports = { resetDatabase, dropEverything, migratedTables };
