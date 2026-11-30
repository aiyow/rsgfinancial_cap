const clean = value => value.replace(/\s+/g, ' ').trim();
const nationalTitle = /^(?:Philippine Identification Card|Pambansang Pagkakakilanlan|PhilID)$/i;
const nationalBackIssue = /^(?:araw ng pagkakaloob|date of issue)\b/i;
const nationalBackPlace = /^(?:lugar ng kapanganakan|place of birth)\b/i;
const nationalNumber = /^\d{4}(?:[- ]?\d{4}){3}$/;
const barangayHeading = /^barangay [\p{L}\p{N}][\p{L}\p{M}\p{N} .'-]{2,45}$/iu;
const barangayNumber = /^[A-Z]{2,10}\d{4}[- ]\d{3,8}$/;
const tinHeading = /^bureau of internal revenue$/i;
const tinNumber = /^\d{3}(?:[- ]\d{3}){2,3}$/;
const controlNumberLabel = /^(?:d[il]?g[il]?tal\s*)?tin\s*id\s*control\s*number\b/i;
const schoolHeading = /^[\p{L}\p{M} .&'-]{3,95}(?:university|college|academy|school)(?:\b.*)?$/iu;
// This printed school heading is sometimes decoded as one word or with a merged letter pair.
const negrosOrientalUniversity = /^negrosorientalstateunivers(?:ity|t)$/i;
const degree = /^(?:bachelor|master|doctor|associate)\s+(?:of|in)\b/i;
const studentLabel = /^(?:student(?:'s)? name|(?:student|school) (?:id|number|no\.?)|learner reference number|LRN)\b/i;

export function registrationIdBoxes(spans) {
  return spans.filter(span => /[\p{L}\p{N}]/u.test(span.text)).map(({ text, score, polygon }) => {
    const xs = polygon.map(point => point[0]);
    const ys = polygon.map(point => point[1]);
    const top = Math.min(...ys);
    const bottom = Math.max(...ys);
    return { text: clean(text), score, left: Math.min(...xs), right: Math.max(...xs),
      top, center: (top + bottom) / 2, height: bottom - top };
  }).sort((a, b) => a.center - b.center || a.left - b.left);
}

export const asCandidate = (box, value = box.text) => ({ value, score: box.score });

export function uniqueIdCandidate(candidates) {
  const distinct = new Map();
  for (const candidate of candidates) {
    const key = candidate.value.normalize('NFKC').toLowerCase();
    if ((distinct.get(key)?.score ?? -1) < candidate.score) distinct.set(key, candidate);
  }
  return distinct.size > 1 ? { ambiguous: true } : distinct.values().next().value ?? {};
}

export function sameIdLine(left, right) {
  return Math.abs(left.center - right.center) < Math.min(left.height, right.height) * 0.55;
}

export function nextIdLine(boxes, anchor) {
  return boxes.find(box => box.center > anchor.center && !sameIdLine(anchor, box)
    && box.center - anchor.center <= anchor.height * 2.6
    && Math.abs(box.left - anchor.left) <= Math.max(7, anchor.height * 1.4));
}

export function identifyRegistrationIdLayout(boxes) {
  const matching = pattern => boxes.filter(box => pattern.test(box.text));
  const [front] = matching(nationalTitle);
  const [backIssue] = matching(nationalBackIssue);
  const [backPlace] = matching(nationalBackPlace);
  if (front || (backIssue && backPlace)) {
    const heading = front ?? (backIssue.score < backPlace.score ? backIssue : backPlace);
    const frontBoxes = front && backIssue && backIssue.left > front.right + front.height * 2
      ? boxes.filter(box => box.left < backIssue.left - front.height) : boxes;
    return {
      type: asCandidate(heading, 'Philippine Identification Card'),
      numberRule: ['PCN|(?:philid|card) (?:no[.]?|number)', nationalNumber],
      number: front ? uniqueIdCandidate(frontBoxes.filter(box => nationalNumber.test(box.text)).map(box => asCandidate(box))) : {},
    };
  }

  const [barangay] = matching(barangayHeading);
  const [municipality] = matching(/^(?:city|municipality) of\b/i);
  const [government] = matching(/^(?:republic of the philippines|republika ng pilipinas)$/i);
  const closeToHeader = municipality ?? government;
  if (barangay && closeToHeader && Math.abs(barangay.center - closeToHeader.center) <= barangay.height * 3) {
    const [nameLabel] = matching(/^(?:name|full name|pangalan)\s*[:#]?$/i);
    return {
      type: asCandidate(barangay, 'Barangay ID'), issuer: asCandidate(barangay),
      number: uniqueIdCandidate(matching(barangayNumber).filter(box => !nameLabel
        || (box.left < nameLabel.left && box.center > nameLabel.center)).map(box => asCandidate(box))),
    };
  }

  const [bir] = matching(tinHeading);
  const controlNumbers = new Set(matching(controlNumberLabel).map(label => nextIdLine(boxes, label)));
  const taxNumbers = matching(tinNumber).filter(box => !controlNumbers.has(box));
  if (bir && (taxNumbers.length || matching(/^(?:taxpayer|tax) identification number\b/i).length)) {
    return { type: asCandidate(bir, 'TIN ID'), issuer: asCandidate(bir),
      numberRule: ['(?:taxpayer|tax) identification number|TIN', tinNumber],
      number: uniqueIdCandidate(taxNumbers.map(box => asCandidate(box))) };
  }

  const [program] = matching(degree);
  const school = boxes.find(box => schoolHeading.test(box.text)
    || negrosOrientalUniversity.test(box.text.replace(/\s+/g, '')));
  if (school) {
    const displayNames = program ? boxes.filter(box => box.center < program.center && box.center > school.center
      && program.center - box.center <= program.height * 2
      && Math.abs(program.left - box.left) <= program.height
      && /^[\p{Lu}\p{M} .,'’\-]+$/u.test(box.text)
      && box.text.split(/\s+/).filter(part => /^\p{Lu}{2}/u.test(part)).length >= 2) : [];
    if (!displayNames.length && !matching(studentLabel).length) return {};
    const issuer = negrosOrientalUniversity.test(school.text.replace(/\s+/g, ''))
      ? asCandidate(school, 'Negros Oriental State University') : asCandidate(school);
    return { type: asCandidate(school, 'School ID'), issuer,
      name: uniqueIdCandidate(displayNames.map(box => asCandidate(box))) };
  }

  return {};
}
