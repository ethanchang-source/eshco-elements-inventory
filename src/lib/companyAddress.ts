// Company address printed on invoice / credit memo PDFs.
// Documents dated on/after ADDRESS_CHANGE_DATE use the new address; earlier (or undated)
// documents keep the old one so re-downloaded PDFs stay identical.
// Comparison is plain YYYY-MM-DD string comparison — no timezone conversion — so it matches
// the date printed on the PDF (same slice(0,10) convention as parseLocalDate in dateUtils).
export const ADDRESS_CHANGE_DATE = '2027-01-01'

const OLD_ADDRESS_LINES: [string, string] = [
  '328 North Rivermede Road, Unit 9',
  'Concord, ON L4K 3N5',
]

const NEW_ADDRESS_LINES: [string, string] = [
  '411 Bradwick Drive, Unit 12',
  'Concord, ON L4K 2P4',
]

export function getCompanyAddressLines(documentDate?: string | null): [string, string] {
  const d = documentDate ? documentDate.slice(0, 10) : ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d >= ADDRESS_CHANGE_DATE) return [...NEW_ADDRESS_LINES]
  return [...OLD_ADDRESS_LINES]
}
