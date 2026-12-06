/**
 * Row shapes as returned by SuiteQL. NetSuite sends every value as a string and omits
 * null columns; NetSuiteClient.suiteql fills the requested columns back in as null.
 * Later milestones add NsJobRow, NsAccountRow, NsItemRow, NsSegmentValueRow, NsBillRow,
 * NsBillLineRow, NsPaymentRow, NsPaymentApplyRow and NsDeletedRow.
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

export interface SuiteQLPage<T> {
  items: T[];
  hasMore: boolean;
  totalResults: number;
  offset: number;
  count: number;
}
