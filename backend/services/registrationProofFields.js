import { rapidOcrFieldThreshold, rapidOcrRows, rapidOcrSource, scanRapidOcrImage } from './rapidOcr.js';
import {
  asCandidate, identifyRegistrationIdLayout, nextIdLine, registrationIdBoxes, sameIdLine, uniqueIdCandidate,
} from './registrationIdLayouts.js';

const tidy = value => value.replace(/\s+/g, ' ').trim();
const comparisonKey = value => tidy(value).normalize('NFKC').toLowerCase();
const text = value => value.length <= 160 && /\p{L}/u.test(value);
const address = value => text(value) && /\p{L}{3}/u.test(value);
const name = value => value.length <= 100 && /\p{L}/u.test(value) && /^[\p{L}\p{M} .,'’\-]+$/u.test(value);
const identifier = value => value.length <= 40 && (value.match(/\d/g)?.length ?? 0) >= 3
  && /^[A-Za-z0-9][A-Za-z0-9 -]+$/.test(value);
const unit = value => /^[A-Za-z]*\d[A-Za-z0-9]*(?:[-/][A-Za-z0-9]+){0,2}$/.test(value) && value.length <= 24;
const months = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';
const monthWord = '(?:' + months + ')[a-z]*';
const wordsDate = new RegExp('^(?:\\d{1,2} ' + monthWord + '|' + monthWord + ' \\d{1,2}),? \\d{4}$', 'i');
const shortPrintedDate = new RegExp('^\\d{1,2} ' + monthWord + ' \\d{2}$', 'i');

function date(value, allowShortYear = false) {
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(value);
  if (iso) return validDay(...iso.slice(1).map(Number));
  const numeric = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(value);
  if (numeric) {
    const [, left, right, year] = numeric.map(Number);
    return validDay(year, left, right) || validDay(year, right, left);
  }
  const spaced = tidy(value.replace(/[-–]/g, ' ').replace(/,(?=\d)/g, ', '));
  const shortYear = allowShortYear && shortPrintedDate.test(spaced);
  if (!shortYear && !wordsDate.test(spaced)) return false;
  const month = months.split('|').indexOf(spaced.match(/[a-z]+/i)[0].slice(0, 3).toLowerCase()) + 1;
  const [day, year] = spaced.match(/\d+/g).map(Number);
  return validDay(shortYear ? 2000 + year : year, month, day);
}

function validDay(year, month, day) {
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// Use explicit labels or a recognized document heading as evidence. Unknown layouts can
// still return partial results without guessing at unlabeled personal data.
const fullNameLabel = '(?:printed |full |cardholder[’\x27]s |student(?:[’\x27]s)? )?name';
const idFields = {
  printedName: [fullNameLabel + '|(?:buong )?pangalan', name],
  idType: ['(?:id|card) type|type of id', text, /^(?:Philippine Identification Card|Pambansang Pagkakakilanlan|PhilID|National ID(?:entification Card)?|Driver[’']?s License|Philippine Passport|Passport|Postal ID(?:entification Card)?|Unified Multi[- ]Purpose ID|UMID|PhilHealth(?: Identification Card| ID)|Voter[’']?s ID|TIN ID|Barangay ID|School ID|Student ID|Senior Citizen ID|PWD ID)$/i],
  idNumber: ['(?:id|card|document|passport|licen[sc]e|philid|philhealth|ss|sss|taxpayer identification|tax identification|barangay id|student(?: id)?|school id) (?:no[.]?|number)|PCN|CRN|TIN|PSN|learner reference number|LRN', identifier],
  birthDate: ['date of birth|birth date|birthday|DOB|petsa ng kapanganakan', date],
  address: ['(?:home |residential |permanent |present )?add?ress|tirahan', address],
  issuingAuthority: ['issuing (?:authority|agency)|issued by|issuer|maykapangyarihang nagkaloob', text],
  issueDate: ['date of issue|date issued|issue date|issued on|(?:araw|petsa) ng pagkakaloob', date],
  expiryDate: ['date of expiry|date of expiration|date of validity|expiration date|expiry date|expiry|valid until|valid thru|expires on|petsa ng pagkawala ng bisa', date],
};
const documentFields = {
  documentType: ['document type|type of document', text, /^(?:lease agreement|rental agreement|contract of lease|authorization letter|letter of authorization|certificate of (?:residency|occupancy)|proof of residence)$/i],
  namedResident: ['(?:named |authorized )?resident(?:[’\x27]s name| name)?|tenant(?:[’\x27]s name| name)?|lessee(?:[’\x27]s name| name)?|authorized (?:person|representative)(?:[’\x27]s name| name)?', name],
  unitNumber: ['unit(?: (?:no[.]?|number))?|apartment(?: (?:no[.]?|number))?', unit],
  propertyAddress: ['(?:property|premises|unit|leased premises) address|address of (?:the )?(?:unit|property|premises)', text],
  documentDate: ['document date|date (?:issued|signed|executed)|signed on|executed on|dated|date', date],
  occupancyStartDate: ['(?:occupancy|tenancy|lease) (?:start date|start|commencement date|commencement|begins)|move[- ]in(?: date)?', date],
  occupancyEndDate: ['(?:occupancy|tenancy|lease) (?:end date|end|expiry date|expires)|move[- ]out(?: date)?', date],
};
const nameParts = {
  surname: ['last name|surname|family name|apelyido', name],
  givenName: ['given names?|first name|(?:mga )?pangalan', name],
  middleName: ['middle name|(?:pang)?gitnang (?:pangalan|apelyido)', name],
};
const labels = '(?:' + [...Object.values(idFields), ...Object.values(documentFields), ...Object.values(nameParts)]
  .map(([label]) => label).join('|') + ')';
const otherLabel = new RegExp('^' + labels + '(?=\\s|[:#–-]|$)', 'i');
const inlineLabel = new RegExp('\\s+' + labels + '\\s*[:#]', 'i');
const otherIdLabel = /^(?:place of birth|lugar ng kapanganakan|blood type|uri ng dugo|sex|gender|kasarian|marital status|kalagayang sibil|digital\s*tin\s*id\s*control\s*number|signature|nationality|issuing post office|control no|PRN|add)\b/i;
const addressContinuation = /^(?:brgy\.?|barangay|north|south)\b|^[\p{L}\p{M} .'-]+,\s*[\p{L}\p{M} .,'-]+$/iu;
const extendedAddressContinuation = /^\d{3,6}\s+\p{L}|\b(?:street|st\.|road|avenue|ave\.|boulevard|blvd\.|metro manila|city|municipality|province|philippines)(?=\b|\s|$)/iu;

function idLabelAnchor(label) {
  const alias = '(?:' + label + ')';
  return new RegExp('^' + alias + '(?=\\s|[:#–/.|-]|$)(?:\\s*[/|]\\s*' + alias
    + '(?=\\s|[:#–-]|$))?(?:\\s*\\([^)]*\\))?\\s*(?:[:#–-]\\s*)*(.*)$', 'i');
}

function collectId(boxes, [label, accepts, heading], { addressLines = 1, allowAbove = false, allowCentered = false } = {}) {
  const anchor = idLabelAnchor(label);
  const candidates = [];
  const isLabel = value => otherLabel.test(value) || otherIdLabel.test(value);
  for (const box of boxes) {
    const match = anchor.exec(box.text);
    if (!match) {
      if (heading?.test(box.text)) candidates.push(asCandidate(box));
      continue;
    }
    let value = tidy(match[1].split(inlineLabel, 1)[0]);
    // The English issue-date caption on the back can be too small to read. Its
    // Filipino label still anchors a date on the same line or directly below.
    if (/^araw ng pagkakaloob\b/i.test(box.text) && /^[/.|]/.test(value)) {
      value = value.match(/\b\d{1,2}\s+[a-z]+\s+\d{4}$/i)?.[0] ?? '';
    }
    if (/^[/|]/.test(value)) value = '';
    let valueBox = box;
    if (!value) {
      const right = boxes.filter(item => item.left >= box.right - 2
        && item.left - box.right <= box.height * 7 && sameIdLine(box, item))
        .sort((a, b) => a.left - b.left)[0];
      valueBox = right && !isLabel(right.text) && accepts(right.text) ? right : nextIdLine(boxes, box);
      if (allowCentered && (!valueBox || !accepts(valueBox.text))) {
        valueBox = boxes.find(item => item.center > box.center && !sameIdLine(box, item)
          && item.center - box.center <= box.height * 2.6
          && item.left <= (box.left + box.right) / 2 && item.right >= (box.left + box.right) / 2 && accepts(item.text));
      }
      if (allowAbove && (!valueBox || !accepts(valueBox.text))) {
        valueBox = boxes.findLast(item => item.center < box.center && !sameIdLine(box, item)
          && box.center - item.center <= box.height * 2.6
          && item.left <= box.right && item.right >= box.left && accepts(item.text));
      }
      if (!valueBox) continue;
      value = valueBox.text.replace(/^[:#]\s*/, '');
    }
    if (!accepts(value) || isLabel(value)) continue;
    let score = Math.min(box.score, valueBox.score);
    for (let line = 1; line < addressLines; line++) {
      const next = nextIdLine(boxes, valueBox);
      if (!next || isLabel(next.text) || !text(value + ' ' + next.text)
        || (!addressContinuation.test(next.text) && !(addressLines > 2 && extendedAddressContinuation.test(next.text)))) break;
      value += ' ' + next.text;
      score = Math.min(score, next.score);
      valueBox = next;
    }
    candidates.push({ value, score });
  }
  return uniqueIdCandidate(candidates);
}

function collect(rows, [label, accepts, heading]) {
  const anchor = new RegExp('^(?:' + label + ')(?=\\s|[:#–-]|$)(?:\\s*\\([^)]*\\))?\\s*(?:[:#–-]\\s*)?(.*)$', 'i');
  const values = new Map();
  for (const [index, row] of rows.entries()) {
    const match = anchor.exec(row.text);
    let value = tidy((match?.[1] ?? '').split(inlineLabel, 1)[0]);
    let score = row.score;
    if (match && !value && rows[index + 1] && !otherLabel.test(rows[index + 1].text)) {
      value = rows[index + 1].text;
      score = Math.min(score, rows[index + 1].score);
    } else if (!match && heading?.test(row.text)) {
      value = row.text;
    }
    if (!value || !accepts(value) || (otherLabel.test(value) && !heading?.test(value))) continue;
    const key = comparisonKey(value);
    if (!values.has(key) || values.get(key).score < score) values.set(key, { value, score });
  }
  if (values.size > 1) return { ambiguous: true };
  return values.values().next().value ?? {};
}

export function assessRegistrationProof(spans, proofType) {
  const isId = proofType === 'ID';
  const rows = isId ? registrationIdBoxes(spans) : rapidOcrRows(spans).map(row => ({ ...row, text: tidy(row.text) }));
  const layout = isId ? identifyRegistrationIdLayout(rows) : {};
  const definitions = isId ? idFields : documentFields;
  const find = isId ? collectId : collect;
  const [numberLabel, numberPattern] = layout.numberRule ?? [];
  const fields = {};
  const fieldConfidence = {};
  const ambiguous = [];
  for (const [key, definition] of Object.entries(definitions)) {
    let rule = key === 'idNumber' && numberPattern ? [numberLabel, value => numberPattern.test(value)] : definition;
    if (key === 'printedName' && layout.splitName) rule = [fullNameLabel + '|buong pangalan', name];
    if (key === 'printedName' && layout.nameLabel) rule = [definition[0] + '|' + layout.nameLabel, name];
    if (key === 'birthDate' && layout.extraBirthLabel) rule = [definition[0] + '|' + layout.extraBirthLabel, date];
    if (layout.shortDates && ['birthDate', 'issueDate', 'expiryDate'].includes(key)) rule = [rule[0], value => date(value, true)];
    let candidate = find(rows, rule, { allowCentered: key === 'idNumber' && layout.centeredNumber });
    if (key === 'idType' && layout.type) candidate = layout.type;
    if (key === 'issuingAuthority' && !candidate.value && !candidate.ambiguous && layout.issuer) candidate = layout.issuer;
    if (key === 'idNumber' && !candidate.ambiguous && layout.number) {
      const fromLayout = layout.number;
      if (fromLayout.ambiguous) candidate = fromLayout;
      else if (candidate.value && fromLayout.value
        && candidate.value.replace(/[- ]/g, '') !== fromLayout.value.replace(/[- ]/g, '')) candidate = { ambiguous: true };
      else if (fromLayout.value && (!candidate.value || candidate.score < fromLayout.score)) candidate = fromLayout;
    }
    if (key === 'address' && layout.type) {
      const addressRule = layout.type.value === 'TIN ID' ? [definition[0] + '|add\\.?', definition[1]] : definition;
      candidate = collectId(rows, addressRule, { addressLines: layout.addressLines ?? 2 });
    }
    if (key === 'issueDate' && layout.issueAbove && !candidate.value && !candidate.ambiguous) {
      candidate = collectId(rows, rule, { allowAbove: true });
    }
    if (key === 'birthDate' && layout.birth && !candidate.value && !candidate.ambiguous && date(layout.birth.value)) candidate = layout.birth;
    if (key === 'printedName' && !candidate.value && !candidate.ambiguous) {
      const combined = layout.nameLabel && idLabelAnchor(layout.nameLabel);
      const nameRows = combined ? rows.filter(box => !combined.test(box.text)) : rows;
      const parts = Object.fromEntries(Object.entries(nameParts).map(([part, rule]) => [part, collectId(nameRows, rule)]));
      if (Object.values(parts).some(part => part.ambiguous)) candidate = { ambiguous: true };
      else if (parts.givenName.value && parts.surname.value) {
        const supplied = [parts.givenName, parts.middleName, parts.surname].filter(part => part.value);
        candidate = { value: supplied.map(part => part.value).join(' '), score: Math.min(...supplied.map(part => part.score)) };
      } else if (layout.name) candidate = layout.name;
    }
    if (key === 'printedName' && candidate.value && layout.name?.value && candidate.score < layout.name.score
      && comparisonKey(candidate.value) === comparisonKey(layout.name.value)) candidate = layout.name;
    fields[key] = candidate.value ?? null;
    fieldConfidence[key] = candidate.score ?? null;
    if (candidate.ambiguous) ambiguous.push(key);
  }
  return { fields, fieldConfidence, ambiguous, needsReview: ambiguous.length > 0 };
}

export function mergeRegistrationProofReadings(first, retry, threshold = rapidOcrFieldThreshold()) {
  const reliable = (reading, key) => reading?.fields[key] != null
    && reading.fieldConfidence[key] >= threshold ? reading.fields[key] : null;
  return Object.fromEntries(Object.keys(first.fields).map(key => {
    if (first.ambiguous.includes(key) || retry?.ambiguous.includes(key)) return [key, null];
    const initial = reliable(first, key);
    const alternative = reliable(retry, key);
    const normalized = value => key === 'idNumber' ? comparisonKey(value).replace(/[- ]/g, '') : comparisonKey(value);
    return [key, initial && alternative && normalized(initial) !== normalized(alternative)
      ? null : initial ?? alternative];
  }));
}

export async function extractRegistrationProofFields(bytes, proofType, options = {}) {
  const requiredFields = proofType === 'ID' ? ['printedName', 'idNumber'] : ['documentType', 'namedResident'];
  const { first, retry } = await scanRapidOcrImage(rapidOcrSource(bytes),
    spans => assessRegistrationProof(spans, proofType), { ...options, requiredFields });
  return mergeRegistrationProofReadings(first, retry);
}
