'use strict';
// Built-in reply classifier: weighted phrase rules. Tuned only on the development split of the
// labelled reply set; the test split was frozen before this file was written.
const { stripQuoted } = require('../../utils/text');

const R = (re, w = 1) => [re, w];

const RULES = {
  ooo: [
    R(/\bout of (the )?office\b|\booo\b|\bout of office\b/, 3), R(/\bauto(matic|mated)?[- ]?(reply|response|message)\b|\bautomatic reply\b/, 2),
    R(/\bon (annual |parental |maternity |paternity |sick |study )?leave\b/, 3), R(/\bon (vacation|holiday|holidays|a sabbatical|sabbatical)\b|\bin urlaub\b|\babwesenheit/, 3),
    R(/\b(back|return(ing)?|returns) (in the office |to the office )?(on|in|next|after|by)\b|\bwill (be )?back\b|\buntil (monday|tuesday|wednesday|thursday|friday|further notice|the|\d)/, 2),
    R(/\blimited (access|connectivity|email access)\b|\bno access to (my )?email\b|\bchecking emails? only occasionally\b|\bnot (checking|monitoring) (this )?(email|inbox|mailbox)?/, 2),
    R(/\baway (at|on|from|until|this week)\b|\bcurrently away\b|\btravel(l)?ing\b|\bbusiness travel\b|\bat a (conference|client site|trade show)\b|\battending (a |the )?(conference|training|trade show)\b/, 2),
    R(/\bno longer (work|with|at)\b|\bhave left the company\b|\bi have left\b|\bmailbox will be deactivated\b/, 3),
    R(/\b(in my absence|meanwhile)\b|\bfor (anything )?urgent( matters)?\b|\bif (your matter is )?urgent\b|\btime-sensitive\b/, 1),
    R(/\bresponses? will be delayed\b|\bexpect delays\b|\bcatch up on email\b|\bwill (reply|respond|get back)( to (you|your email))? (when|upon|on|after|within|as soon)\b|\bout today\b|\boffline\b/, 2),
    R(/\bnot monitored over the weekend\b|\bover the (weekend|holidays)\b/, 2),
  ],
  spam: [
    R(/\bclick (here|to)\b|\bclaim (your )?prize\b|\bcongratulations\b|\byou have been selected\b|\bwin (a|an)\b/, 3),
    R(/\bfree (iphone|consultation|audit|trial of our)\b|\b\d+% off\b|\bbuy one get one\b|\blimited (time|spots|offer)\b|\bact now\b|\bexclusive offer\b|\buse code\b/, 3),
    R(/\bearn \$|\bguaranteed\b|\bcrypto\b|\bloan\b|\bno credit check\b|\binvestment opportunity\b|\bpassive income\b|\bprince\b|\btransferring funds\b/, 3),
    R(/\bticket ?#?\d+|\bcase \d+|\breference number\b|\bticketing system\b|\b(ticket|case) has been (created|opened|logged)\b|\ba ticket has been opened\b/, 3),
    R(/\b(automated|automatic) (confirmation|notice|system message|message)\b|\bdo not reply\b|\bplease do not reply\b|\bdelivery status notification\b/, 3),
    R(/\byour (message|email|request|submission|inquiry) (has been|was|is) (received|logged|queued|processed)|\bwe received your (inquiry|request|message)\b|\bmessage received by\b/, 2),
    R(/\bverify your account\b|\bmailbox (storage )?is full\b|\bupgrade your quota\b|\bnew voicemail\b|\blogging in here\b/, 3),
    R(/\bwe (offer|provide|are a leading|are hiring)\b|\bour (app|seo|ppc|development|security) (team|agency|plugin|services)\b|\bguest post\b|\bdatabase for sale\b|\bvirtual assistants?\b|\bbook a call with our sales rep\b/, 3),
    R(/\bunsubscribe from our newsletter\b|\bweekly digest\b|\bupdate your preferences\b|\bwebinar\b|\bsurvey request\b|\brate your (recent )?experience\b|\bebook\b|\bfollowers\b|\bboost your\b/, 3),
    R(/\bdear (sir|madam|friend)\b|\bhello dear\b|\bhi friend\b|\bknow you better\b|\bdm for details\b|\bwork from home\b|\bonly accepts mail from approved senders\b|\binbox is used for .* only\b/, 3),
  ],
  not_interested: [
    R(/\bnot interested\b|\bno interest\b|\bnot (really )?(a fit|a match|for us|relevant|a priority|something we need)\b|\bisn'?t a (priority|fit|match)\b/, 3),
    R(/\bno,? thanks?\b|\bno thank you\b|\bthanks,? but no\b|\bbut no\.?$|\bi'?ll pass\b|\bwe'?(re| are)? going to pass\b|^pass\.?$|\bwe'?ll pass\b|^no\.?$/, 3),
    R(/\bremove (me|my email)\b|\bunsubscribe\b|\bopt (me )?out\b|\btake me off\b|\bstop (emailing|contacting|sending)\b|\bplease stop\b|\bdon'?t (contact|email) me\b|\bdo not (contact|email|follow up)\b/, 3),
    R(/\balready (use|have|signed|built|work with)\b|\bhappy with (it|our|the|them)\b|\bhandle (this|it) in-house\b|\bno change planned\b|\bnot looking (to|for)\b/, 2),
    R(/\bno budget\b|\bcutting costs\b|\bwon'?t be adding\b|\bdecided (to go|not|against|in a different)\b|\bdifferent direction\b|\bnothing to discuss\b|\bpolicy doesn'?t allow\b|\bdon'?t (need|think this is)\b|\bnot something we need\b/, 2),
  ],
  follow_up_required: [
    R(/\b(reach out|circle back|check back|follow up|ping me|contact me|try (me )?again|reconnect|remind me)\b.{0,40}\b(in|after|next|later|then|when)\b|\btry again (later|after|next)\b/, 3),
    R(/\bremind me\b|\bsend me a reminder\b|\bfollow up in\b|\bcircle back\b|\breach out again\b|\btry me again\b/, 2),
    R(/\b(next|this) (quarter|month|year)\b|\bq[1-4]\b|\blater in the year\b|\bmaybe (later|next)\b|\bnot (right )?now\b|\bafter the holidays\b|\bin (january|february|march|april|may|june|july|august|september|october|november|december|spring|summer|autumn)\b/, 2),
    R(/\bnot the right person\b|\bnot my area\b|\bnot the decision maker\b|\bmakes these decisions\b|\b(talk|speak) to (our|my)\b|\bcontact (our|my) (colleague|manager|cto|ceo|head|marketing|procurement)\b|\bforward(ing)? (this|it)\b|\bpass this to\b|\bcheck with (my|our)\b|\bprocurement\b|\bhead office\b/, 3),
    R(/\bwho are you\b|\bhow did you (get|find)\b|\bremind me what\b|\bwhat (exactly )?does your company do\b|\bwhat is the catch\b|\bwhat makes you different\b|\bclarify\b|\bwhere are you based\b|\bdo you work with\b|\bwho else have you\b|\bis (this|it) (gdpr|a paid)\b|\brun this past\b/, 3),
    R(/\blet me think\b|\bget back to you\b|\bi'?ll let you know\b|\bneed to check\b|\bnot sure\b|\bfrozen\b|\bswamped\b|\bhectic\b|\bbusy season\b|\btiming is bad\b|\bin the middle of\b|\brestructuring\b|\bsettle (in|down)\b/, 2),
    R(/\bbefore i can say\b|\bneed to understand\b|\bi'?d need to\b/, 2),
  ],
  interested: [
    R(/\blet'?s (talk|chat|do it|discuss|set|book|meet)\b|\b(can|could) we (meet|talk|chat|do a (quick |short )?call|set up)\b|\bhappy to (chat|talk|hear|take|explore|do a call)\b|\bcount me in\b/, 3),
    R(/\b(quick|short|15[- ]minute|brief) (call|chat|intro)\b|\bwhen are you free\b|\b(tuesday|wednesday|thursday|monday|friday)( or \w+)? (afternoon|morning) would\b/, 2),
    R(/\b(book|set up|schedule|grab) (a |the )?(call|meeting|time|slot|demo)\b|\bsend (me )?(an |a )?invite\b|\bcalendar\b|\bworks for me\b|\bhow about (monday|tuesday|wednesday|thursday|friday)\b|\bare you free\b|\bwhat days\b|\btimes next week\b/, 3),
    R(/\bsend (me |over )?(more |some )?(details|info|information|pricing|a proposal|the deck|a deck|case studies)\b|\bshare (pricing|a deck|a recording|more)\b|\bcan you send pricing\b|\bpricing\b|\bhow much\b|\bper seat\b/, 2),
    R(/\bdemo\b|\bfree trial\b|\b(learn|know|hear|tell me) more\b|\bkeen\b|\bopen to\b|\bcurious\b|\bi'?m listening\b|\bnext step\b|\bwe'?d like to move\b|\bevaluating\b|\bbudget planned\b|\bneed help with\b/, 2),
    R(/\binterested\b|\binteresting\b|\bsounds (good|interesting|great)\b|\bworth a conversation\b|\bgood timing\b|\bright time\b|\bgood fit\b|\bcould help\b|\bdefinitely\b|\bwould love\b|\blove the idea\b|\byes\b|\bsure\b|\bgerne\b|\bok(ay)?,? (sounds|i'?m)\b|\bappreciate the personal\b|\b(looks|is|very) relevant (for|to) us\b|\blooks relevant\b|\bwould like to hear more\b/, 2),
    R(/\bwhat would switching involve\b|\bhow does it integrate\b|\bwhat results\b|\bminimum contract\b|\bimplementation timeline\b|\bwho else in\b/, 1),
  ],
};

const UNSUBSCRIBE = /\bremove (me|my email)\b|\bunsubscribe me\b|^\s*unsubscribe\b|\bopt (me )?out\b|\btake me off\b|\bstop (emailing|contacting|sending)\b|\bplease stop\b|\bdon'?t (contact|email) me\b|\bdo not (contact|email|follow up)\b|\b(mailing )?list\b.*\b(remove|off)\b|\bfrom your (database|list)\b/;
const COMPLAINT = /\breport(ed)? (this|you|it)\b|\bi'?ll report\b|\bthis is spam\b|\bmarked as spam\b|\bspamming\b/;
const PRIORITY = ['ooo', 'spam', 'not_interested', 'follow_up_required', 'interested'];

function classify(rawText) {
  const text = stripQuoted(rawText).toLowerCase().replace(/[’]/g, "'").trim();
  // "not interested" must not count as "interested"
  const positiveText = text.replace(/\bnot interested\b|\bno interest\b|\bnot really interested\b/g, ' ');
  const scores = {};
  const matched = {};
  for (const [label, rules] of Object.entries(RULES)) {
    const t = label === 'interested' ? positiveText : text;
    scores[label] = 0;
    matched[label] = [];
    for (const [re, w] of rules) {
      const m = t.match(re);
      if (m) { scores[label] += w; matched[label].push(m[0]); }
    }
  }
  const ranked = PRIORITY.map((l) => [l, scores[l]]).sort((a, b) => b[1] - a[1] || PRIORITY.indexOf(a[0]) - PRIORITY.indexOf(b[0]));
  const [label, top] = ranked[0];
  const second = ranked[1][1];
  const unsubscribe = label !== 'spam' && UNSUBSCRIBE.test(text);
  const complaint = label !== 'spam' && COMPLAINT.test(text);
  if (!top) return { label: 'unknown', confidence: 0.3, unsubscribe, complaint, reason: 'No known phrases matched.', scores };
  const strength = Math.min(1, top / 3);
  const confidence = Number((0.4 + 0.55 * strength * (top / (top + second))).toFixed(2));
  return { label, confidence, unsubscribe, complaint, reason: `Matched: ${matched[label].slice(0, 3).join('; ')}`, scores };
}

module.exports = { classify, RULES };
