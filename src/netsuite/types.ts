/**
 * Row shapes as returned by SuiteQL. NetSuite sends every value as a string and omits
 * null columns; NetSuiteClient.suiteql fills the requested columns back in as null.
 * Mappers select dates with TO_CHAR so they arrive as 'YYYY-MM-DD' or 'YYYY-MM-DD HH24:MI:SS'
 * in the account time zone, whatever the NetSuite user's date preference.
 * Later milestones add NsAccountRow, NsItemRow, NsSegmentValueRow, NsBillRow, NsBillLineRow,
 * NsPaymentRow and NsPaymentApplyRow (M9).
 */

export interface NsVendorRow {
  id: string;
  entityid: string;
  companyname: string | null;
  isperson: 'T' | 'F';
  firstname: string | null;
  lastname: string | null;
  email: string | null;
  phone: string | null;
  fax: string | null;
  url: string | null;
  taxidnum: string | null;
  isinactive: 'T' | 'F';
  datecreated: string;
  lastmodifieddate: string;
  addr1: string | null;
  addr2: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  country: string | null;
}

export interface NsJobRow {
  id: string;
  entityid: string;
  companyname: string | null;
  /** BUILTIN.DF display text, e.g. 'In Progress'. */
  entitystatus: string | null;
  jobtype: string | null;
  startdate: string | null;
  projectedenddate: string | null;
  enddate: string | null;
  parent: string | null;
  isinactive: 'T' | 'F';
  datecreated: string;
  lastmodifieddate: string;
  addr1: string | null;
  addr2: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  country: string | null;
}

/** Custom segment value record (customrecord_<segmentId>). Dates aliased from created / lastmodified. */
export interface NsSegmentValueRow {
  id: string;
  name: string;
  description: string | null;
  parent: string | null;
  isinactive: 'T' | 'F';
  datecreated: string;
  lastmodifieddate: string;
}

/** "Other charge" item named {project number}-{code}.{type}, joined to its job. */
export interface NsCostCodeItemRow {
  id: string;
  itemid: string;
  displayname: string | null;
  project: string | null;
  projectnumber: string | null;
  isinactive: 'T' | 'F';
  datecreated: string;
  lastmodifieddate: string;
}

/** projecttask. (verify column names in a real account) */
export interface NsProjectTaskRow {
  id: string;
  title: string;
  project: string;
  parent: string | null;
  status: string | null;
  datecreated: string;
  lastmodifieddate: string;
}

export interface NsAccountRow {
  id: string;
  acctnumber: string | null;
  fullname: string;
  accttype: string;
  description: string | null;
  parent: string | null;
  isinactive: 'T' | 'F';
  datecreated: string;
  lastmodifieddate: string;
}

export interface NsItemRow {
  id: string;
  itemid: string;
  displayname: string | null;
  itemtype: string;
  purchasedescription: string | null;
  cost: string | null;
  expenseaccount: string | null;
  incomeaccount: string | null;
  assetaccount: string | null;
  isinactive: 'T' | 'F';
  datecreated: string;
  lastmodifieddate: string;
}

/** transaction WHERE type IN ('VendBill', 'VendCred'). */
export interface NsBillRow {
  id: string;
  type: 'VendBill' | 'VendCred';
  tranid: string | null;
  entity: string | null;
  trandate: string | null;
  duedate: string | null;
  memo: string | null;
  foreigntotal: string | null;
  status: string | null;
  datecreated: string;
  lastmodifieddate: string;
}

/** transactionline of a bill or credit, with the strategy's cost code / cost type columns. */
export interface NsBillLineRow {
  bill: string;
  billtype: 'VendBill' | 'VendCred';
  id: string;
  linesequencenumber: string | null;
  item: string | null;
  expenseaccount: string | null;
  entity: string | null;
  memo: string | null;
  quantity: string | null;
  rate: string | null;
  netamount: string | null;
  isbillable: 'T' | 'F';
  costcode: string | null;
  costtype: string | null;
  datecreated: string;
  lastmodifieddate: string;
}

/** NetSuite's deleted-records table. (verify column names in a real account) */
export interface NsDeletedRow {
  id: string;
  recordtype: string;
  deleteddate: string;
}

export interface SuiteQLPage<T> {
  items: T[];
  hasMore: boolean;
  totalResults: number;
  offset: number;
  count: number;
}

/** transaction of type VendPymt, with the main line's (bank) account. */
export interface NsPaymentRow {
  id: string;
  tranid: string | null;
  entity: string | null;
  trandate: string | null;
  memo: string | null;
  foreigntotal: string | null;
  status: string | null;
  tobeprinted: 'T' | 'F';
  voided: 'T' | 'F';
  bankaccount: string | null;
  /** Display value of settings.paymentMethodField, when configured. */
  paymentmethod: string | null;
  datecreated: string;
  lastmodifieddate: string;
}

/** previoustransactionlinelink: a payment (nextdoc/nextline) applied to a bill (previousdoc). */
export interface NsPaymentApplyRow {
  payment: string;
  line: string;
  bill: string | null;
  amount: string | null;
  datecreated: string;
  lastmodifieddate: string;
}
