// Decides where each answer comes from. No DOM here, so it can be tested in Node.
export const norm = (s) =>
  String(s ?? '').normalize('NFKC').replace(/[✱*]/g, '').replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim().toLowerCase();

// Anchored on purpose: "Email of your referee" must not receive your email.
const RULES = [
  ['firstName', /^(legal )?(first|given) name( s)?$/],
  ['lastName', /^(legal )?(last|family) name$|^surname$/],
  ['preferredName', /^preferred (first )?name( .*)?$/],
  ['fullName', /^(your |full |legal |full legal )?name$/],
  ['email', /^(your )?e ?mail( address)?$/],
  ['phone', /^(mobile |your )?(phone|telephone|mobile)( number)?$/],
  ['linkedin', /^(link to )?(your )?linked ?in( profile)?( url| link)?$/],
  ['github', /^(link to )?(your )?git ?hub( profile)?( url| link)?$/],
  ['website', /^(personal |your )?(website|portfolio)( url| link)?$/],
  ['company', /^(current|most recent) (company|employer)$/],
  ['country', /^country( of residence)?$/],
  ['location', /^(current )?location( city)?$|^city$|^where are you (currently )?(based|located)$/],
];

// AI never answers these: they need your own saved answer.
const SENSITIVE = new RegExp(`\\b(${[
  'visas?', 'sponsor\\w*', 'right to (work|live)', 'work (permit|rights|status)', 'legally', 'authori[sz]\\w*', 'eligib\\w*', 'citizen\\w*', 'residen(t|cy)', 'nationality', 'immigration', 'h ?1b', 'green card', '(pre )?settled status', 'leave to remain', 'share code', 'us person', 'passport',
  'salary', 'compensation', 'pay', 'wages?', 'remuneration', 'earn(ings?)?', '(hourly|daily|day|expected|desired|current) (rate|package)', 'rate expect\\w*', 'bonus',
  'gender', 'sex', 'sexual', 'transgender', 'non binary', 'pronouns?', 'lgbt\\w*', 'identify', 'race', 'racial', 'ethnic\\w*', 'ancestry', 'heritage', 'hispanic', 'latin[oax]', 'religio\\w*', 'faith', 'political', 'trade union', 'marital', 'veteran', 'military',
  'disab\\w*', 'neuro\\w*', 'health', 'medical', 'medication', 'illness\\w*', 'impairments?', '(long term|health|medical) conditions?', 'adjustments?', 'accommodations?', 'vaccin\\w*', 'pregnan\\w*', 'carer', 'caring responsibilit\\w*', 'caregiver',
  'address', 'age', 'date of birth', 'dob', 'criminal', 'convict\\w*', 'arrest\\w*', 'clearance', 'background check', 'credit (check|history)', 'bankrupt\\w*', 'national insurance', 'social security', 'ssn', 'bank (account|details)', 'relatives?', 'family members?',
].join('|')})\\b`);
// Legal agreements are never ticked for you, not even from a saved answer.
const CONSENT = /\b(i (agree|consent|accept|acknowledge|certify|confirm)|consent|privacy|policy|gdpr|terms|agreement|certify|acknowledge)\b/;

// All a draft gets from the profile. Name, email, phone and address stay on this computer, except where the CV has them.
export const draftFacts = ({ jobs = [], education = [], skills = '', linkedin = '', github = '', website = '' }) =>
  ({ jobs, education, skills, linkedin, github, website });

export const isSensitive = (f) => SENSITIVE.test(norm(`${f.label} ${f.help ?? ''}`));
// A lone tick box is a statement to agree to, however it is worded.
export const isConsent = (f) =>
  (f.type === 'checkbox' && f.options?.length === 1) ||
  CONSENT.test(norm(`${f.label} ${f.help ?? ''}`)) ||
  !!f.options?.some((o) => /^i (agree|consent|accept|acknowledge|certify|confirm|understand)\b/.test(norm(o)));

// Workday's own names for its boxes, the same in every language.
const KEYS = {
  'legalName--firstName': 'firstName', 'legalName--lastName': 'lastName', addressLine1: 'address', city: 'city', postalCode: 'postcode',
  countryRegion: 'region', country: 'country', countryPhoneCode: 'country', phoneNumber: 'nationalPhone', phoneType: 'phoneType',
  emailAddress: 'email', skills: 'skills', linkedInAccount: 'linkedin',
};
const ENTRY_KINDS = ['workExperience', 'education', 'webAddress'];
const ENTRY_KEYS = {
  jobTitle: 'title', companyName: 'company', location: 'location', startDate: 'from', endDate: 'to', roleDescription: 'description',
  schoolName: 'school', school: 'school', degree: 'degree', fieldOfStudy: 'field', gradeAverage: 'grade', firstYearAttended: 'from', lastYearAttended: 'to',
  url: 'url',
};

/** Pairs each entry on the page with one from the profile. Returns how many more the page needs, by kind. */
export function matchEntries(fields, profile) {
  const links = ['linkedin', 'github', 'website'].filter((k) => profile[k] && !(k === 'linkedin' && fields.some((f) => !f.entry && /linked ?in/i.test(f.label))));
  const mine = { workExperience: profile.jobs ?? [], education: profile.education ?? [], webAddress: links.map((k) => ({ url: profile[k] })) };
  const more = {};
  for (const [kind, list] of Object.entries(mine)) {
    const left = [...list];
    const panels = Map.groupBy(fields.filter((f) => f.entry?.kind === kind), (f) => f.entry.n);
    const now = (panel, ...keys) => norm(panel.find((f) => keys.includes(f.key))?.current);
    const take = (panel, item) => {
      if (!item) return;
      left.splice(left.indexOf(item), 1);
      for (const f of panel) f.item = item;
    };
    const blank = [];
    // Workday may have filled some from your CV, in its own order. Pair those by name, never by position.
    for (const panel of panels.values()) {
      if (!panel.some((f) => f.current)) { blank.push(panel); continue; }
      const name = now(panel, 'companyName', 'schoolName', 'school', 'url');
      const title = now(panel, 'jobTitle');
      take(panel, name && left.find((i) => norm(i.company ?? i.school ?? i.url) === name && (!title || norm(i.title) === title)));
    }
    for (const panel of blank) take(panel, left[0]);
    if (left.length) more[kind] = left.length;
  }
  return more;
}

// Employers word degrees their own way: "Bachelor's Degree", "Bachelors". Only used when one option fits.
const LEVELS = [/bachelor|\bB\.?(Sc|A|Eng|Tech)\b/i, /master|\bM\.?(Sc|A|Eng|Tech|S)\b/i, /doctor|\bPh\.?D\b/i, /high school|secondary/i];
function sameDegree(mine, options = []) {
  if (!mine || options.some((o) => norm(o) === norm(mine))) return mine;
  const level = LEVELS.find((re) => re.test(mine));
  const fits = level ? options.filter((o) => level.test(o)) : [];
  return fits.length === 1 ? fits[0] : mine;
}

function resolveEntry(field) {
  const { item, key } = field;
  if (!item) return { reason: 'Does not match an entry in your profile' };
  if (key === 'currentlyWorkHere') return item.current ? { values: [field.options[0]], source: 'profile' } : { skip: true };
  if (key === 'endDate' && item.current) return { skip: true };
  if (!(key in ENTRY_KEYS)) return { reason: 'Needs your answer' };
  const value = key === 'degree' ? sameDegree(item.degree, field.options) : item[ENTRY_KEYS[key]];
  return value ? { values: [value], source: 'profile' } : { reason: 'Not in your profile' };
}

// Education boxes outside Workday, named by their labels.
// shortcut: always your newest school, since these forms show one entry; pair entries by position if a form shows several.
const SCHOOL = [
  ['school', /^(school|university|college|institution)( name)?$/],
  ['degree', /^degree( type| level)?$/],
  ['field', /^(field of study|major|discipline|subject|course)$/],
  ['from', /^start (date )?year$/],
  ['to', /^(end|graduation) (date )?year$/],
  ['month', /^(start|end|graduation) (date )?month$/],
];
function schoolAnswer(key, field, item) {
  const [name] = SCHOOL.find(([, re]) => re.test(key)) ?? [];
  if (!name) return null;
  if (!item) return { reason: 'Add your education to your profile' };
  if (name === 'month') return { reason: 'Your profile has years only: choose the month on the page' };
  const value = name === 'degree' ? sameDegree(item.degree, field.options) : item[name];
  return value ? { values: [value], source: 'profile' } : { reason: 'Not in your profile' };
}

/** → {values, source} to fill, {reason} to leave for the user, {skip} to say nothing, or null to ask the AI. */
export function resolve(field, profile, saved) {
  if (field.entry && ENTRY_KINDS.includes(field.entry.kind)) return resolveEntry(field);
  const key = norm(field.label);
  if (!key) return { reason: 'No question text found' };
  if (field.type === 'file')
    return /\b(resume|résumé|cv|curriculum vitae)\b/.test(key)
      ? { values: ['cv'], source: 'profile. Check the page shows the upload finished' }
      : { reason: 'File upload: add it yourself' };
  if (isConsent(field)) return { reason: 'Agreement or tick box: read and answer it yourself' };
  if (saved[key]) return { values: saved[key], source: isSensitive(field) ? 'saved answer. Check it is right for this job and country' : 'saved answer' };
  if (field.private) return { reason: 'Personal question: needs your answer' };
  const school = schoolAnswer(key, field, profile.education?.[0]);
  if (school) return school;
  const rule = KEYS[field.key] ? [KEYS[field.key]] : RULES.find(([, re]) => re.test(key));
  if (rule) {
    const p = { ...profile, fullName: `${profile.firstName ?? ''} ${profile.lastName ?? ''}`.trim(),
      city: profile.location?.split(',')[0].trim(), phoneType: profile.phone && (field.options?.find((o) => /mobile|cell/i.test(o)) ?? 'Mobile'),
      // The country code has its own box, so the space after it is what tells us where the number starts.
      nationalPhone: profile.phone?.match(/^\+\d+[ -]+(.+)$/)?.[1] };
    if (rule[0] === 'nationalPhone' && profile.phone && !p.nationalPhone) return { reason: 'Put a space after the country code in your profile, like +44 7700 900123' };
    if (rule[0] === 'skills' && p.skills) return { values: p.skills.split(',').map((s) => s.trim()).filter(Boolean), source: 'profile' };
    const value = p[rule[0]] || (rule[0] === 'preferredName' && p.firstName);
    return value ? { values: [value], source: 'profile' } : { reason: 'Not in your profile' };
  }
  if (isSensitive(field)) return { reason: 'Personal question: needs your answer' };
  if (field.type === 'search' || field.type === 'date') return { reason: 'Choose it on the page' };
  return null;
}

/** Workday starts with the job's country, which may not be yours. Returns your value when the page has another one. */
export function wrongCountry(field, profile) {
  if (!['country', 'countryPhoneCode'].includes(field.key) || !profile.country) return '';
  const same = (s) => norm(String(s).replace(/\(?\+\d+\)?/, '')).replace(/^united states of america$/, 'united states');
  return same(field.current) === same(profile.country) ? '' : profile.country;
}

/** Drops anything the form did not offer, so an invented option is never used. */
export function checkAnswer(field, values) {
  const clean = (Array.isArray(values) ? values : []).map((v) => String(v).trim()).filter(Boolean);
  if (!field.options?.length) return clean.slice(0, 1);
  const ok = clean.flatMap((v) => field.options.find((o) => norm(o) === norm(v)) ?? []);
  return field.multiple ? ok : ok.slice(0, 1);
}
