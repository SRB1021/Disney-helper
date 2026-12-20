// Restaurants: ThemeParks.wiki only gives name + location (+ sometimes live status), so the
// kind of food and the "theme" are worked out from the name. First matching rule wins per group.

// How you eat there.
const KIND_RULES = [
  ['bar', /\b(bar|lounge|tap house|pub|cantina|cava|wine|beer cart|oga's|tune-in|brown derby lounge|izakaya|dawa|nomad lounge|thirsty river|biergarten|rose & crown pub|polar pub)\b/i],
  ['snack', /\b(treats?|sweets?|ice cream|scoops|bakery|bakeri|boulangerie|patisserie|confectionery|candy|goodies|cr[eê]pes? [àa] emporter|crêpes|poutinerie|funnel cake|karamell|swirled|milk stand|slurpin|frozen|coffee|caf[eé] au|kettle|dole|aloha isle|sunshine tree|astrofizz|energy bytes|refreshment|warming hut|kusafiri|zuri's|beverages|market|outpost|cart|grab-n-goof|lunching pad|tilly|tidal|lowtide|avalunch|leaning palms|freddy's)\b/i],
  ['sit', /\b(restaurant|royal table|banquet|steakhouse|tavern|dine-in|brown derby|prime time|hollywood & vine|trattoria|ristorante|tiffins|tusker house|garden grill|le cellier|coral reef|biergarten|akershus|chefs de france|teppan|takumi|nine dragons|san angel inn|tony's town square|plaza restaurant|be our guest|cinderella|crystal palace|liberty tree|monsieur paul|hacienda|space 220 restaurant|via napoli|tutto italia|rose & crown dining|shiki-sai|yak & yeti restaurant|rainforest|spice road table$|sommerfest|\bsci-fi\b|50's|fife & drum|yorkshire)\b/i],
];

// What it's like: cuisine or setting. A place can have several.
const THEME_RULES = [
  ['Character dining', /cinderella|akershus|tusker house|crystal palace|garden grill|hollywood & vine|chef mickey|tiffins/i, 'sit'],
  ['Italian', /italia|napoli|pizza|trattoria|ristorante|tutto|pizzafari/i],
  ['Mexican', /hacienda|san angel|cantina de san|choza|tequila|pecos|mexic|taqu|catalina eddie/i],
  ['French', /france|fran[cç]ais|cr[eê]perie|cr[eê]pes|monsieur paul|boulangerie|patisserie|les halles|les vins|impressions/i],
  ['Japanese', /japan|takumi|teppan|katsura|shiki-sai|tokyo|sushi|izakaya|kabuki|mitsukoshi/i],
  ['Chinese / Asian', /nine dragons|lotus blossom|yak & yeti|tiffins|warung|asia|china|spice road|chinese|kat saka/i],
  ['African', /tusker|harambe|zuri|flame tree|kusafiri|dawa|nomad|jiko|boma|safari|smiling crocodile|tamu/i],
  ['German', /biergarten|sommerfest|block & hans|karamell|germany/i],
  ['British', /rose & crown|yorkshire|uk beer|fish shop|fife & drum|liberty tree/i],
  ['Norwegian', /akershus|kringla|norway|stave/i],
  ['Moroccan', /tangierine|morocco|spice road|medina/i],
  ['Canadian', /le cellier|poutinerie|canada/i],
  ['Barbecue & steak', /bbq|barbecue|smokehouse|steak|roundup|flame tree|regal eagle|pecos/i],
  ['Sci-fi & space', /space 220|sci-fi|tomorrowland|cosmic|docking bay|geo-82|astro|galactic|pizza planet|oga's|ronto|epic eats|star wars|satu'li|pandora/i],
  ['Retro & classic', /50's|diner|dockside|rosie's|brown derby|trolley|abc commissary|hollywood|tony's town|sleepy hollow|casey's|main street|ice cream parlor/i],
  ['Adventure & jungle', /jungle|skipper|tortuga|tropical|polynesian|tiki|rainforest|crocodile|yak & yeti|flame tree|pizzafari|warung/i],
  ['Fairytale & castle', /be our guest|cinderella|gaston|friar|beak and barrel|prince eric|storybook|pinocchio|cheshire|fantasyland|gaston/i],
  ['Sweets & treats', /treat|sweet|ice cream|scoops|confection|candy|goodies|swirled|funnel|karamell|bakery|bakeri|milk stand|slurp|kettle|frozen|aloha isle|astrofizz|energy bytes|dole/i, 'snack'],
  ['Coffee & bakery', /coffee|caf[eé]|bakery|bakeri|boulangerie|patisserie|kusafiri|sunshine tree/i],
  ['Drinks & lounges', /bar\b|lounge|pub\b|tap house|cantina|cava|wine|beer|tavern|brewery/i, 'bar'],
  ['American', /american|diner|grill|burger|sandwich|express|commissary|harbour house|backlot|lunch box|café|cafe|tavern|fare|plaza|saloon|smokehouse|market/i],
];

const SEATED_KIND_FORCE = /cinderella|akershus|be our guest|le cellier|chefs de france|tusker house|garden grill|space 220 restaurant|via napoli|tutto italia|monsieur paul|takumi|teppan|nine dragons|san angel inn|tiffins|yak & yeti restaurant|rose & crown dining|hollywood & vine|brown derby$|50's prime|sci-fi dine|tony's town square|crystal palace|liberty tree|plaza restaurant|rainforest cafe|biergarten|coral reef|sommerfest|spice road table$|shiki-sai: sushi|fife|le cellier/i;

// Known exceptions to the name rules.
const KIND_OVERRIDE = [[/tomorrowland terrace|tortuga tavern|gaston's tavern|diamond horseshoe/i, 'quick'], [/skipper canteen|plaza restaurant|tusker house/i, 'sit']];

function classify(name) {
  const n = name || '';
  let kind = 'quick';                                            // default: counter service
  for (const [k, re] of KIND_RULES) if (re.test(n)) { kind = k; break; }
  if (SEATED_KIND_FORCE.test(n) && !/\b(to go|lounge|beverages)\b/i.test(n)) kind = 'sit';
  for (const [re, k] of KIND_OVERRIDE) if (re.test(n)) kind = k;
  const themes = [];
  for (const [t, re, onlyKind] of THEME_RULES) {
    if (onlyKind && onlyKind !== kind) continue;
    if (re.test(n)) themes.push(t);
  }
  if (!themes.length) themes.push(kind === 'snack' ? 'Sweets & treats' : kind === 'bar' ? 'Drinks & lounges' : 'American');
  if (kind === 'bar' && !themes.includes('Drinks & lounges')) themes.push('Drinks & lounges');
  return { kind, themes: [...new Set(themes)].slice(0, 3), character: themes.includes('Character dining') };
}

const KIND_LABEL = { sit: 'Sit-down meal', quick: 'Quick bite', snack: 'Snack / treat', bar: 'Drinks & lounge' };

// Does a restaurant fit the request { id?, kind?, theme? }? Closed places never do.
function matches(r, req = {}) {
  if (r.status === 'CLOSED' || r.status === 'REFURBISHMENT') return false;
  if (req.id) return r.id === req.id;
  if (req.kind && req.kind !== 'any' && r.kind !== req.kind) return false;
  if (req.theme && req.theme !== 'any' && !r.themes.includes(req.theme)) return false;
  return true;
}

module.exports = { classify, matches, KIND_LABEL };
