/**
 * Row shapes as returned by SuiteQL. NetSuite sends every value as a string and omits
 * null columns; NetSuiteClient.suiteql fills the requested columns back in as null.
 * Mappers select dates with TO_CHAR so they arrive as 'YYYY-MM-DD' or 'YYYY-MM-DD HH24:MI:SS'
 * in the account time zone, whatever the NetSuite user's date preference.
 * Later milestones add NsAccountRow, NsItemRow, NsSegmentValueRow, NsBillRow, NsBillLineRow,
 * NsPaymentRow and NsPaymentApplyRow.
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
