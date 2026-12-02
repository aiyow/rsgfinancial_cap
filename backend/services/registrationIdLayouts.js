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
const passportNumber = /^[A-Z]\d{7}[A-Z]?$/i;
const umidNumber = /^\d{4}[- ]?\d{7}[- ]?\d$/;
const philHealthNumber = /^\d{2}-\d{8}-\d$/;
const driverNumber = /^[A-Z]\d{2}[- ]?\d{2}[- ]?\d{6}$/i;
const postalNumber = /^(?:\d[- ]?){11}\d(?: [A-Z])?$/i;
const seniorNumber = /^(?=(?:\D*\d){3})[A-Z\d][A-Z\d -]{2,39}$/i;
const philHealthBirth = /^((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2},? ?\d{4}|\d{4}[-/]\d{1,2}[-/]\d{1,2})(?:\s*[-–]?\s*(?:male|female|[MF]))?$/i;
const philippinePassportTitle = /^(?:philippine passport|pasaporte\s*(?:[/|]\s*)?passport|passport|pasaporte)$/i;
const postalCaptionNumber = /^P(?:R|A|H)N\s*[:#-]?\s*(\d{12}(?: [A-Z])?)(?:\s+POSTAL)?$/i;
const plausibleName = value => /^[\p{L}\p{M}][\p{L}\p{M} .,'’\-]+$/u.test(value)
  && value.split(/\s+/).length >= 2
  && !/\b(?:address|philhealth|barangay|city|municipality|postal|signature|surname)\b/i.test(value);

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

function identifyPhilHealthCard(boxes) {
  const issuer = boxes.find(box => /^(?:philhealth(?: id| identification card)?|philippine health insurance corporation)$/i.test(box.text));
  if (!issuer) return null;
  const numbers = boxes.filter(box => philHealthNumber.test(box.text) && box.center > issuer.center
    && box.center - issuer.center <= Math.max(box.height, issuer.height) * 12);
  const number = uniqueIdCandidate(numbers.map(box => asCandidate(box)));
  if (!numbers.length && !boxes.some(box => /^(?:philhealth (?:id|identification card)|PIN\b)/i.test(box.text))) return null;
  const layout = {
    type: asCandidate(issuer, 'PhilHealth ID'), issuer: asCandidate(issuer, 'PhilHealth'),
    numberRule: ['(?:philhealth (?:id )?(?:no[.]?|number)|philhealth identification number|PIN)', philHealthNumber],
    number: number.value ? { ...number, score: Math.min(issuer.score, number.score) } : number,
  };
  if (!number.value) return layout;
  const numberBox = numbers.find(box => box.text === number.value && box.score === number.score);
  const name = nextIdLine(boxes, numberBox);
  if (name && plausibleName(name.text)) {
    layout.name = { ...asCandidate(name), score: Math.min(layout.number.score, name.score) };
    const birth = nextIdLine(boxes, name);
    const date = birth?.text.match(philHealthBirth)?.[1];
    if (date) layout.birth = { value: date, score: Math.min(layout.name.score, birth.score) };
  }
  return layout;
}

function readPostalLayout(boxes, heading) {
  const address = boxes.find(box => /^address\b/i.test(box.text) && box.center > heading.center);
  if (!address) return {};
  const name = boxes.findLast(box => box.center < address.center && !sameIdLine(box, address)
    && address.center - box.center <= Math.max(address.height, box.height) * 2.6
    && Math.abs(box.left - address.left) <= Math.max(7, address.height * 1.4)
    && plausibleName(box.text));
  const numbers = boxes.flatMap(box => {
    if (box.center <= address.center || box.left >= address.left) return [];
    const value = postalCaptionNumber.exec(box.text)?.[1];
    return value ? [{ value, score: Math.min(heading.score, box.score) }] : [];
  });
  return {
    name: name && { value: name.text, score: Math.min(heading.score, address.score, name.score) },
    number: uniqueIdCandidate(numbers),
  };
}

function readPassportMrz(boxes) {
  const lines = boxes.map(box => ({ ...box, text: box.text.toUpperCase().replace(/\s/g, '').replace(/[‹«]/g, '<') }));
  const top = lines.find(box => /^P<PHL[A-Z<]{39}$/.test(box.text));
  if (!top) return {};
  const bottom = lines.find(box => box.center > top.center && box.center - top.center <= top.height * 3
    && Math.abs(box.left - top.left) <= top.height * 2
    && /^[A-Z0-9<]{9}\d[A-Z]{3}\d{7}[MF<]\d{7}[A-Z0-9<]{16}$/.test(box.text));
  if (!bottom) return { top };

  const [, surname, given] = /^P<PHL([A-Z]+(?:<[A-Z]+)*)<<([A-Z]+(?:<[A-Z]+)*)<*$/.exec(top.text) ?? [];
  const names = surname && given && asCandidate(top, `${given} ${surname}`.replace(/</g, ' '));
  // ICAO Doc 9303, TD3 line 2: the first nine positions are followed by their check digit.
  const rawNumber = bottom.text.slice(0, 9);
  const number = rawNumber.replace(/<+$/, '');
  const total = [...rawNumber].reduce((sum, character, index) => {
    const value = character === '<' ? 0 : parseInt(character, 36);
    return sum + value * [7, 3, 1][index % 3];
  }, 0);
  return { top, names, number: passportNumber.test(number) && total % 10 === Number(bottom.text[9])
    ? asCandidate(bottom, number) : null };
}

function identifyReferenceCard(boxes) {
  const first = pattern => boxes.find(box => pattern.test(box.text));
  const passport = first(philippinePassportTitle);
  const mrz = readPassportMrz(boxes);
  const philippinePassport = mrz.top || (passport && (/^philippine passport$/i.test(passport.text)
    || first(/republic of the philippines|republika ng pilipinas/i)));
  if (philippinePassport) return {
    type: asCandidate(passport || mrz.top, 'Philippine Passport'), splitName: true,
    numberRule: ['passport (?:no[.]?|number)|pasaporte (?:blg[.]?|bilang)', passportNumber],
    number: mrz.number, name: mrz.names,
  };

  const umid = first(/^(?:unified multi[- ]purpose (?:id|identification(?: card)?)|UMID)$/i);
  if (umid) return {
    type: asCandidate(umid, 'UMID'), splitName: true, addressLines: 4,
    extraBirthLabel: 'sex [MF] date of birth',
    numberRule: ['CRN|common reference number', umidNumber],
  };

  const license = first(/^(?:(?:(?:non[- ]?)?professional|philippine) )?driver[’']?s licen[sc]e$/i);
  if (license) {
    const issuer = first(/^land transportation office$/i);
    return {
      type: asCandidate(license, "Driver's License"), issuer: issuer && asCandidate(issuer),
      nameLabel: 'last name[, .]+first name[, .]+middle name',
      numberRule: ['(?:driver[’\x27]s )?licen[sc]e (?:no[.]?|number)', driverNumber],
      addressLines: 3,
    };
  }

  const postal = first(/^postal (?:identity|identification) card$|^postal id$/i);
  if (postal) {
    const issuer = first(/^philippine postal corporation$|^phlpost$/i);
    return {
      type: asCandidate(postal, 'Postal ID'), issuer: issuer && asCandidate(issuer), shortDates: true, addressLines: 3,
      ...readPostalLayout(boxes, postal),
      nameLabel: '(?:first name[, .]+)?middle name[, .]+surname(?:[, .]+suffix)?',
      numberRule: ['PRN|postal reference number', postalNumber],
    };
  }

  const localSenior = first(/^office of (?:the )?senior citizens? affairs$/i);
  const senior = first(/^(?:national commission of senior citizens|senior citizen (?:id|identification card))$/i);
  if (localSenior || senior) {
    const issuer = localSenior || first(/^national commission of senior citizens$/i);
    return {
      type: asCandidate(senior || localSenior, 'Senior Citizen ID'), issuer: issuer && asCandidate(issuer),
      splitName: !localSenior, issueAbove: Boolean(localSenior), centeredNumber: !localSenior, addressLines: 3,
      numberRule: [localSenior ? 'control (?:no[.]?|number)|id (?:no[.]?|number)' : 'id (?:no[.]?|number)', seniorNumber],
    };
  }
  return identifyPhilHealthCard(boxes);
}

export function identifyRegistrationIdLayout(boxes) {
  const reference = identifyReferenceCard(boxes);
  if (reference) return reference;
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
