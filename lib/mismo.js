// A MISMO 3.4 loan file for one client, the kind LendingPad's Import button takes.
// It only holds what you know. No guesses, no Social Security number, no credit score and no application date, so it comes in as a lead.
const esc = (v) => String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// el('A', [...]) is a box holding others. Empty boxes are left out.
const el = (name, kids, attrs = '') => { const body = Array.isArray(kids) ? kids.filter(Boolean).join('') : kids == null || kids === '' ? '' : esc(kids); return body ? `<${name}${attrs}>${body}</${name}>` : ''; };
const nest = (path, kids) => path.split('/').reduceRight((inner, name) => el(name, [inner]), Array.isArray(kids) ? kids.filter(Boolean).join('') : kids);
const cash = (n) => (Number(n) > 0 ? Number(n).toFixed(2) : '');
const KINDS = { heloc: 'HELOC', cashout: 'Cash-out refinance' }, LIENS = { FirstLien: 'First', SecondLien: 'Second' }, USES = { PrimaryResidence: 'Primary home', SecondHome: 'Second home', Investment: 'Investment property' };

function mismo(c, { kind, lien, amount, use, here }, now = new Date()) {
  const address = [el('AddressLineText', c.address), el('CityName', c.city), el('PostalCode', c.zip), el('StateCode', c.state)], owed = cash(c.loan);
  const body = el('MESSAGE', [
    nest('ABOUT_VERSIONS/ABOUT_VERSION', [el('CreatedDatetime', now.toISOString().replace(/\.\d+/, ''))]),
    nest('DEAL_SETS/DEAL_SET/DEALS/DEAL', [
      nest('COLLATERALS/COLLATERAL/SUBJECT_PROPERTY', [here && el('ADDRESS', address), el('PROPERTY_DETAIL', [el('PropertyEstimatedValueAmount', cash(c.value)), el('PropertyUsageType', use)]), nest('PROPERTY_VALUATIONS/PROPERTY_VALUATION/PROPERTY_VALUATION_DETAIL', [el('PropertyValuationAmount', cash(c.value))])]),
      owed && el('LIABILITIES', [el('LIABILITY', [el('LIABILITY_DETAIL', [el('LiabilityType', 'MortgageLoan'), el('LiabilityUnpaidBalanceAmount', owed)])], ' SequenceNumber="1" xlink:label="LIABILITY_1"')]),
      el('LOANS', [el('LOAN', [
        el('LOAN_DETAIL', [el('BorrowerCount', '1'), el('HELOCIndicator', String(kind === 'heloc'))]),
        el('REFINANCE', [el('RefinanceCashOutAmount', cash(c.cashOut)), el('RefinanceCashOutDeterminationType', 'CashOut')]),
        el('TERMS_OF_LOAN', [el('BaseLoanAmount', cash(amount)), el('LienPriorityType', lien), el('LoanPurposeType', 'Refinance'), el('MortgageType', 'Conventional')]),
      ], ' LoanRoleType="SubjectLoan" SequenceNumber="1" xlink:label="LOAN_1"')]),
      nest('PARTIES/PARTY', [
        el('INDIVIDUAL', [el('CONTACT_POINTS', [c.email && el('CONTACT_POINT', [nest('CONTACT_POINT_EMAIL', [el('ContactPointEmailValue', c.email)])]), c.phone && el('CONTACT_POINT', [nest('CONTACT_POINT_TELEPHONE', [el('ContactPointTelephoneValue', c.phone)]), nest('CONTACT_POINT_DETAIL', [el('ContactPointRoleType', 'Mobile')])])]), el('NAME', [el('FirstName', c.first), el('LastName', c.last)])]),
        el('ROLES', [el('ROLE', [el('BORROWER', [el('BORROWER_DETAIL', [el('BorrowerBirthDate', c.birthday)]), c.address && nest('RESIDENCES/RESIDENCE', [el('ADDRESS', address), el('RESIDENCE_DETAIL', [el('BorrowerResidencyType', 'Current')])])]), el('ROLE_DETAIL', [el('PartyRoleType', 'Borrower')])], ' SequenceNumber="1" xlink:label="BORROWER_1"')]),
      ]),
      owed && el('RELATIONSHIPS', ['<RELATIONSHIP SequenceNumber="1" xlink:from="LIABILITY_1" xlink:to="BORROWER_1" xlink:arcrole="urn:fdc:mismo.org:2009:residential/LIABILITY_IsAssociatedWith_ROLE"/>']),
    ]),
  ], ' xmlns="http://www.mismo.org/residential/2009/schemas" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:ULAD="http://www.datamodelextension.org/Schema/ULAD" xmlns:DU="http://www.datamodelextension.org/Schema/DU" MISMOReferenceModelIdentifier="3.4.032420160128"');
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + body + '\n';
}
module.exports = { mismo, KINDS, LIENS, USES };
