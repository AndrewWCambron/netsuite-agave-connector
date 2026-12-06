-- Mock NetSuite storage. Physical tables are prefixed ns_; db.ts creates a view per table
-- with NetSuite's name (vendor, transaction, ...) that SuiteQL queries run against.
-- The views hide _written_at, and hide rows written less than MOCK_VISIBILITY_DELAY_SECONDS ago.
-- "transaction" is reserved in SQLite: quote it in mock SQL; db.ts quotes it in SuiteQL.
-- Dates are ISO text in the account time zone: 'YYYY-MM-DD' or 'YYYY-MM-DD HH:MM:SS'.
-- Fields that SuiteQL returns as list IDs (entitystatus, jobtype, status) hold display text,
-- so BUILTIN.DF(x) can return x unchanged.

CREATE TABLE IF NOT EXISTS ns_entityaddress (
  nkey INTEGER PRIMARY KEY,
  addressee TEXT,
  addr1 TEXT,
  addr2 TEXT,
  city TEXT,
  state TEXT,
  zip TEXT,
  country TEXT,
  _written_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ns_vendor (
  id INTEGER PRIMARY KEY,
  entityid TEXT NOT NULL,
  externalid TEXT UNIQUE,
  isperson TEXT NOT NULL DEFAULT 'F',
  companyname TEXT,
  firstname TEXT,
  lastname TEXT,
  email TEXT,
  phone TEXT,
  fax TEXT,
  url TEXT,
  taxidnum TEXT,
  isinactive TEXT NOT NULL DEFAULT 'F',
  subsidiary INTEGER,
  defaultbillingaddress INTEGER REFERENCES ns_entityaddress(nkey),
  datecreated TEXT NOT NULL,
  lastmodifieddate TEXT NOT NULL,
  _written_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ns_customer (
  id INTEGER PRIMARY KEY,
  entityid TEXT NOT NULL,
  externalid TEXT UNIQUE,
  isperson TEXT NOT NULL DEFAULT 'F',
  companyname TEXT,
  firstname TEXT,
  lastname TEXT,
  email TEXT,
  phone TEXT,
  url TEXT,
  terms TEXT,
  isinactive TEXT NOT NULL DEFAULT 'F',
  subsidiary INTEGER,
  defaultbillingaddress INTEGER REFERENCES ns_entityaddress(nkey),
  datecreated TEXT NOT NULL,
  lastmodifieddate TEXT NOT NULL,
  _written_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ns_job (
  id INTEGER PRIMARY KEY,
  entityid TEXT NOT NULL,
  externalid TEXT UNIQUE,
  companyname TEXT,
  parent INTEGER REFERENCES ns_customer(id),
  entitystatus TEXT,
  jobtype TEXT,
  startdate TEXT,
  projectedenddate TEXT,
  enddate TEXT,
  isinactive TEXT NOT NULL DEFAULT 'F',
  subsidiary INTEGER,
  defaultbillingaddress INTEGER REFERENCES ns_entityaddress(nkey),
  datecreated TEXT NOT NULL,
  lastmodifieddate TEXT NOT NULL,
  _written_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ns_account (
  id INTEGER PRIMARY KEY,
  acctnumber TEXT,
  fullname TEXT NOT NULL,
  accttype TEXT NOT NULL,
  description TEXT,
  parent INTEGER,
  isinactive TEXT NOT NULL DEFAULT 'F',
  externalid TEXT UNIQUE,
  datecreated TEXT NOT NULL,
  lastmodifieddate TEXT NOT NULL,
  _written_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ns_item (
  id INTEGER PRIMARY KEY,
  itemid TEXT NOT NULL,
  displayname TEXT,
  itemtype TEXT NOT NULL,
  purchasedescription TEXT,
  cost REAL,
  expenseaccount INTEGER REFERENCES ns_account(id),
  incomeaccount INTEGER REFERENCES ns_account(id),
  assetaccount INTEGER REFERENCES ns_account(id),
  isinactive TEXT NOT NULL DEFAULT 'F',
  externalid TEXT UNIQUE,
  createddate TEXT NOT NULL,
  lastmodifieddate TEXT NOT NULL,
  _written_at INTEGER NOT NULL DEFAULT 0
);

-- Custom segment value records. name holds the code, description the label.
CREATE TABLE IF NOT EXISTS ns_customrecord_cseg_cost_code (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  parent INTEGER REFERENCES ns_customrecord_cseg_cost_code(id),
  isinactive TEXT NOT NULL DEFAULT 'F',
  externalid TEXT UNIQUE,
  created TEXT NOT NULL,
  lastmodified TEXT NOT NULL,
  _written_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ns_customrecord_cseg_cost_type (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  isinactive TEXT NOT NULL DEFAULT 'F',
  externalid TEXT UNIQUE,
  created TEXT NOT NULL,
  lastmodified TEXT NOT NULL,
  _written_at INTEGER NOT NULL DEFAULT 0
);

-- Project tasks (cost codes when costCodeDesign = project_task). status holds display text.
CREATE TABLE IF NOT EXISTS ns_projecttask (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  project INTEGER NOT NULL REFERENCES ns_job(id),
  parent INTEGER REFERENCES ns_projecttask(id),
  status TEXT NOT NULL DEFAULT 'Not Started',
  externalid TEXT UNIQUE,
  createddate TEXT NOT NULL,
  lastmodifieddate TEXT NOT NULL,
  _written_at INTEGER NOT NULL DEFAULT 0
);

-- type: VendBill, VendCred, VendPymt, PurchOrd. status holds display text.
CREATE TABLE IF NOT EXISTS ns_transaction (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL,
  tranid TEXT,
  externalid TEXT,
  entity INTEGER,
  trandate TEXT NOT NULL,
  duedate TEXT,
  memo TEXT,
  foreigntotal REAL,
  status TEXT,
  tobeprinted TEXT NOT NULL DEFAULT 'F',
  voided TEXT NOT NULL DEFAULT 'F',
  customform INTEGER,
  subsidiary INTEGER,
  createddate TEXT NOT NULL,
  lastmodifieddate TEXT NOT NULL,
  _written_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE (type, externalid)
);

-- id is the line ID within its transaction; mainline = 'T' is the header line (id 0).
-- Bill expense and item lines carry negative netamount (NetSuite's sign for bills).
CREATE TABLE IF NOT EXISTS ns_transactionline (
  id INTEGER NOT NULL,
  "transaction" INTEGER NOT NULL REFERENCES ns_transaction(id),
  linesequencenumber INTEGER NOT NULL,
  mainline TEXT NOT NULL DEFAULT 'F',
  taxline TEXT NOT NULL DEFAULT 'F',
  item INTEGER REFERENCES ns_item(id),
  expenseaccount INTEGER REFERENCES ns_account(id),
  account INTEGER REFERENCES ns_account(id),
  entity INTEGER,
  memo TEXT,
  quantity REAL,
  rate REAL,
  netamount REAL,
  isbillable TEXT NOT NULL DEFAULT 'F',
  cseg_cost_code INTEGER REFERENCES ns_customrecord_cseg_cost_code(id),
  cseg_cost_type INTEGER REFERENCES ns_customrecord_cseg_cost_type(id),
  projecttask INTEGER REFERENCES ns_projecttask(id),
  createdfrom INTEGER,
  _written_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("transaction", id)
);

-- Payment (nextdoc/nextline) applied to a bill (previousdoc/previousline).
CREATE TABLE IF NOT EXISTS ns_previoustransactionlinelink (
  previousdoc INTEGER NOT NULL,
  previousline INTEGER NOT NULL,
  nextdoc INTEGER NOT NULL,
  nextline INTEGER NOT NULL,
  linktype TEXT NOT NULL,
  foreignamount REAL,
  _written_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (previousdoc, previousline, nextdoc, nextline)
);

CREATE TABLE IF NOT EXISTS ns_deletedrecord (
  id INTEGER NOT NULL,
  recordtype TEXT NOT NULL,
  name TEXT,
  deleteddate TEXT NOT NULL,
  _written_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (recordtype, id)
);
