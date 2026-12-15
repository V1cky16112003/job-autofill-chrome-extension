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
const SENSITIVE =
  /\b(visas?|sponsor\w*|right to work|work permit|legally|authori[sz]\w*|eligib\w*|citizen\w*|residen(t|cy)|nationality|immigration|salary|compensation|pay expect\w*|rate expect\w*|gender|sex|sexual|transgender|pronouns?|race|racial|ethnic\w*|hispanic|latin[oax]|disab\w*|neuro\w*|health|medical|us person|address|veteran|military|religio\w*|marital|pregnan\w*|age|date of birth|criminal|convict\w*|clearance|national insurance|social security|passport)\b/;
// Legal agreements are never ticked for you, not even from a saved answer.
const CONSENT = /\b(i (agree|consent|accept|acknowledge|certify|confirm)|consent|privacy|policy|gdpr|terms|agreement|certify|acknowledge)\b/;

export const isSensitive = (f) => SENSITIVE.test(norm(`${f.label} ${f.help ?? ''}`));
// A lone tick box is a statement to agree to, however it is worded.
export const isConsent = (f) =>
  (f.type === 'checkbox' && f.options?.length === 1) ||
  CONSENT.test(norm(`${f.label} ${f.help ?? ''}`)) ||
  !!f.options?.some((o) => /^i (agree|consent|accept|acknowledge|certify|confirm|understand)\b/.test(norm(o)));

/** → {values, source} to fill, {reason} to leave for the user, or null to ask the AI. */
export function resolve(field, profile, saved) {
  const key = norm(field.label);
  if (!key) return { reason: 'No question text found' };
  if (field.type === 'file')
    return /\b(resume|résumé|cv|curriculum vitae)\b/.test(key)
      ? { values: ['cv'], source: 'profile. Check the page shows the upload finished' }
      : { reason: 'File upload: add it yourself' };
  if (isConsent(field)) return { reason: 'Agreement: read and answer it yourself' };
  if (saved[key]) return { values: saved[key], source: isSensitive(field) ? 'saved answer. Check it is right for this job and country' : 'saved answer' };
  const rule = RULES.find(([, re]) => re.test(key));
  if (rule) {
    const p = { ...profile, fullName: `${profile.firstName ?? ''} ${profile.lastName ?? ''}`.trim() };
    const value = p[rule[0]] || (rule[0] === 'preferredName' && p.firstName);
    return value ? { values: [value], source: 'profile' } : { reason: 'Not in your profile' };
  }
  if (isSensitive(field)) return { reason: 'Personal question: needs your answer' };
  return null;
}

/** Drops anything the form did not offer, so an invented option is never used. */
export function checkAnswer(field, values) {
  const clean = (Array.isArray(values) ? values : []).map((v) => String(v).trim()).filter(Boolean);
  if (!field.options?.length) return clean.slice(0, 1);
  const ok = clean.flatMap((v) => field.options.find((o) => norm(o) === norm(v)) ?? []);
  return field.multiple ? ok : ok.slice(0, 1);
}
