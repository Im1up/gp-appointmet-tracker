/* Voice commands: turns what someone said into something to do. People don't
   stick to set phrases, so this looks for what matters in any order: which count, how many, and
   whether that's more or fewer. To keep ordinary talk from changing a count, every word has to be
   one it knows: "take two EA off please" is a command, "take two tablets after food" isn't. */
(function () {
  "use strict";

  const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
    "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
  const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
  const MOST = 30; // a bigger change than this in one go is more likely misheard than meant
  const list = (s) => s.split(" ");

  const NUMBER = `(?:\\d+|${[...ONES, ...TENS].join("|")})`;

  // How many are left, with the words run together: "nine EA appointments left" can be heard as "9A left",
  // "5VA appointments left" or "ADA appointments left". Where it's more of a guess, "maybe" makes the tracker check first.
  const COUNT = "(?:ea|sda|hub|routine|on the day|urgent|gp)", LEFT = "(?:left|remaining)", REST = `(?=(?:appts|(?:(?:are|is|still|now) )?${LEFT})\\b)`;
  const re = (s, flags) => new RegExp(s, flags);
  function runTogether(text) {
    let t = text.replace(/\bremain(s|der)?\b/g, "remaining").replace(re(`\\b(appts|${COUNT}) (flat|lives|levels?|lift)$`), "$1 left").replace(/ (\d+) lives$/, " $1 left")
      .replace(/^eh (?=\S+ )/, "").replace(re(`^(who|who've|you) got (?=${NUMBER} )`), "we've got ")
      .replace(re(`\\b(${NUMBER}) (fda|sta|s t a|sd) ${REST}`, "g"), "$1 sda ")
      .replace(re(`\\b(${LEFT}|free|available) to (use|book|take|give)( out)?\\b`), "$1") // "9 left to book" isn't booking any
      .replace(re(`^take off (?=${NUMBER} ${COUNT}( appts)? ${LEFT}$)`), "maybe ")
      .replace(re(`^(to|too) (?=${COUNT}( appts)? ${LEFT}$)`), "maybe 2 ").replace(re(`^for (?=${COUNT}( appts)? ${LEFT}$)`), "maybe 4 ").replace(re(`^(aid|ate|eat) (?=${COUNT}( appts)? ${LEFT}$)`), "maybe 8 ")
      .replace(re(`^(${COUNT})( appts)? (for|far|to|too) (${LEFT})$`), (m, f, a, n, l) => `maybe ${f}${a || ""} ${n[0] === "f" ? 4 : 2} ${l}`);
    if (!/\b(add|put|plus|back|take|taken|took|gone|used|booked|off|away|lost)\b/.test(t)) t = t.replace(re(`\\b(${NUMBER}) more (?=.*\\b${LEFT}\\b)`), "$1 "); // "only one more left"
    if (/\b(sda|hub|routine|gp|urgent|emergency|on the day)\b/.test(t)) return t.replace(re(`\\b(${NUMBER}) (a|e|eh|ay) ${REST}`, "g"), "$1 "); // it's another count
    if (re(`\\b(room|number|desk|bay) ${NUMBER} a\\b`).test(t)) return t;
    return t.replace(re(`\\b([2-9])8 a ${REST}`, "g"), "maybe $1 ea ").replace(re(`\\bten(i|ny|nie) a ${REST}`), "10 ea ")
      .replace(re(`\\b(${NUMBER}) (a|va|v a|e|ay|eh|ai|ais|ga|ba|es|e s) ${REST}`, "g"), "$1 ea ").replace(re(`\\b(${NUMBER}) (da|d a) ${REST}`, "g"), "maybe $1 ea ")
      .replace(re(`\\b(ada|aea|aida) ${REST}`), /^(how|what|what's|any|is|are|do|have|no|tell|check)\b/.test(t) ? "ea " : "maybe 8 ea ").replace(re(`^a ea (?=(appts )?${LEFT}$)`), "maybe 8 ea ");
  }

  // things that sound alike or get written in more than one way
  const TIDY = [
    [/[’`]/g, "'"], [/([a-z])-(?=\d)/g, "$1 minus "], [/(\d)(?=[a-z])/g, "$1 "], [/([a-z])(?=\d)/g, "$1 "], // "EA-8", "6GP", "noc3"
    [/\b(tak(en|ing)|bokani) (?=(ea|sda|appointment|hub)\b)/g, "take an "], [/\barrest (?=(hub|pub)\b)/g, "a resp "], [/\bgroutine\b/g, "routine"], [/\b(nac|tick)(?= \d)/g, "take"],
    [/(^|\s)[-–−](?=\d)/g, "$1minus "], [/\+/g, " plus "], [/=/g, " is "], [/\b(equals|equal to)\b/g, "is"], [/\be\.\s?a\.?(?=\W|$)/g, "ea"], [/\bs\.\s?d\.\s?a\.?(?=\W|$)/g, "sda"],
    [/[^a-z0-9' ]+/g, " "], [/ {2,}/g, " "], [/\bg p\b/g, "gp"],
    [/\b(s ?d ?a|asda|s ?d ?[es]|s ?d has|std|esda|zest(y|ie?) ?a|[sc]es ?t(ia?|a|ier|er)( a(?= ?\d))?|sesda|cesda|sust(i|y) ?a)('?s)?\b/g, "sda"], [/\b(e ?a|e ?a ?a|e ?e ?a|e a s|ea s)('?s)?\b/g, "ea"],
    [/\b(respiratory|resp|respe|rest|res|rasp|risk|wresp|risp|race|race p|arrest|raspberry)('?s)? ?(hub|pub|pubbed|up|have|hop|top)s?\b|\b(res?p?[pb]ub(ber|s)?|resphub|respiratory|resp|hub)s?\b/g, "hub"],
    [/\b(apartments?|appoint|a ?point(ments?)?|point(ment)?|appointed)(?=,? (minus|plus|count|number|left)\b)/g, "appointment"],
    [/\b(appointment|slot|app|appt)('?s|s')?\b/g, "appts"], [/\broutine'?s\b/g, "routine"], [/\bgps?\b/g, "gp"],
    [/\b(ga|va|ba|e 8|ai)(?= (\d+|plus|minus|down|up|add|take|left|count|number|set|is|to|now)\b)/g, "ea"], [/\b(\d+|the|how many) (va|v a|e s|es|ai|ais|eas)(?= left\b|$)/g, "$1 ea"], [/\be 8 of\b/g, "ea to"],
    [/\bon the (date|dates|data)\b( of\b)?/g, "on the day"], [/\bargent\b|\burge in\b|\burgents\b/g, "urgent"], [/\bshould be\b/g, "is"], [/\b(run|ran) out of\b/g, "no"], [/\brun down\b/g, "rundown"], [/\bbumpy a\b/g, "bump ea"], [/\b6 ?ca\b/g, "6 ea"], [/\bmore es (?=(have|has|gone))/g, "more ea "], [/\bnesda\b/g, "any sda"], [/^(we|we've|we have) no (ea|sda|hub|routine|appts)$/, "no $2 left"], [/\bwe're on (?=\d|\S+ (ea|sda|hub)\b)/g, "we've got "], [/\bhow's\b/g, "what's"], [/^(\S+) has none( left)?$/, "$1 is none"], [/^there's no (?=\S+ left$)/, "no "], [/^how many are (es|eas)$/, "how many ea"], [/^(tummy|to me) /, "tell me "], [/^who about /, "what about "], [/^(hummy|hominy|how me|how money|harmony) /, "how many "], [/\bten ?off\b/g, "10 off"], [/^but (?=.* back$)/, "put "],
    [/^(nut|nuc|nox|noc|knocks|nock|not) (?=.* off )/, "knock "], [/\b(andu|and do|un do)\b/g, "undo"], [/\bgotten total\b/g, "got in total"], [/\b(and|on) do (that|it)\b/g, "undo $2"], [/^he (?=(give|gave) me )/, ""],
    [/^(someone|somebody|one|they|a patient|patient|the patient)('s|'ve| has| have)?( just)? cancell?ed( so| and| then)? +(?=\S+ )/, ""],
    [/\b(any|an|anti|take a|n) (ai|a i|a|e|ear|eh|air)(?= (off|away|back|gone|from|appts?)\b|$)/g, "$1 ea"], [/\bany ea (?=(off|away)\b)/g, "an ea "], [/^take any ea$/, "take an ea"], [/\bhow many (ears|years|ease|e's)\b/g, "how many ea"], [/\b(roti|routing|retain|route in|ruti|routines|rooting)\b/g, "routine"],
    [/\b(damn|dawn|town)(?= \d)/g, "down"], [/^(rid|red|reed) me\b/, "read me"], [/\bwhere are we up to\b/g, "where are we at"], [/\bssta\b|\bsd(?=$)/g, "sda"], [/^why are we (with|on|at)\b/, "where are we with"], [/^(tommy|tell my|tell mi) /, "tell me "], [/^(domini|how mini|how manny|hominid|how man) /, "how many "], [/\bknock (dine|time)\b/g, "knock 9"], [/^watch (on|the|we|have)\b/, "what's $1"],
    [/\b(respf|restev|racp|recp|raspf) (hub|up)\b|\b(rest|resp) public\b/g, "hub"], [/\b(retina|retine|rutina|rotina|routina)\b/g, "routine"],
    [/^(we're|we are) (all )?out of (?=\S)(.*)$/, "no $3 left"],
    runTogether, // before "for today" becomes "on the day"
    [/\b(over all)\b/g, "overall"], [/\ball together\b/g, "altogether"], [/\b(on today|for today|same day|the day)\b(?! routine)/g, (m) => (m === "the day" ? m : "on the day")],
    [/\ba couple( of)?\b|\bcouple( of)?\b/g, "2"], [/\ba few\b/g, "few"],
  ];

  const DOWN = list("minus take taking took taken off away remove removed subtract deduct lose lost less fewer knock knocked drop dropped down use used using book booked gone reduce decrease lower rid cross filled given shave chop cut subtracting minusing dropping losing");
  const UP = list("add adding added plus increase raise bump"), WEAK_UP = list("put back up more extra onto return returned");
  const SET = list("set make change update reset correct");
  const ASK = list("what what's whats how where where's when when's any which tell show check read remind list");
  const ALL = list("all total overall altogether whole entire combined lot everything");
  const COUNTS = list("ea sda hub routine appts total all gp urgent emergency");
  const FILLER = list("none them what're 's or ones please can could would will you we i i've we've i'll we'll i'd i'm we're just need want to too let's let me us okay ok right so now um uh er erm oh no yes yeah hey thanks thank the our my of on in for from by at with it it's is are was were be been being that that's this these those there there's a an another single more today today's day left remaining available still got have has had do does did get give go going gonna current currently number numbers amount amounts count counts everything many nothing much about doing looking like one's ones and then also actually sorry only next date last again up down back wrong say help tracker not each please's");
  const MORE = list("up free open spare empty bookable room slots update status rundown summary breakdown figure figures tally score situation looking running quick quickly real sorry actually again also well then than bring brought by down only same time moment far altogether overall whole entire combined lot if possible morning afternoon know wondering wonder see hear find out say saying much about");
  const KNOWN = new Set([...MORE, ...ALL, ...DOWN, ...UP, ...WEAK_UP, ...SET, ...ASK, ...COUNTS, ...FILLER]);

  // spoken numbers become digits: "twenty two" is 22
  function digits(words) {
    const out = [];
    for (const w of words) {
      const one = ONES.indexOf(w), ten = TENS.indexOf(w);
      const last = out[out.length - 1];
      if (one > 0 && one < 10 && last && last.tens) out[out.length - 1] = { text: String(last.tens + one) };
      else if (one >= 0) out.push({ text: String(one) });
      else if (ten >= 0) out.push({ text: String((ten + 2) * 10), tens: (ten + 2) * 10 });
      else out.push({ text: w });
    }
    return out.map((x) => x.text);
  }

  function field(has) {
    const found = [has("ea") && "ea", has("sda") && "sda", has("hub") && "resp", has("routine") && "routineF2f"].filter(Boolean);
    if (found.length > 1) return "unclear";
    if (found[0] === "routineF2f" && has("all")) return "allRoutine";
    if (found[0] === "ea" && has("total")) return "eaTotal";
    if (found.length) return found[0];
    // "appointments" by itself could mean the urgent ones or everything: see `vague`
    if (has("gp") || has("urgent") || has("emergency")) return "appts";
    if (has("total") || (has("appts") && ALL.some(has))) return "total";
    return has("appts") ? "appts" : null;
  }

  // one sentence: a command, or null
  function sentence(text) {
    if (/\bmaybe\b/.test(text)) { // not sure of it: only a figure for a count is worth checking
      const cmd = sentence(text.replace(/\bmaybe\b ?/g, "").trim());
      return cmd && cmd.kind === "set" ? { ...cmd, check: true } : null;
    }
    let t = ` ${text} `;
    // little words that are really numbers or verbs, judged by what's next to them
    t = t.replace(new RegExp(` (minus|plus|add|take|less|down|up|knock) (to|too) (?!${NUMBER} |the |ea |sda |hub |routine |appts |on )`, "g"), " $1 2 ")
      .replace(new RegExp(` (minus|plus|add|take|less|down|up|knock) for (?!${NUMBER} )`, "g"), " $1 4 ")
      .replace(/^ (had|at|and) (?=\S+ (ea|sda|hub|routine|appts|gp|to|back) )/, " add ");
    const words = digits(t.trim().split(/\s+/).filter(Boolean));
    if (!words.length) return null;
    const plain = words.join(" ");
    if (plain === "help" || plain === "what can i say") return { kind: "help" };
    if (words.some((w) => !/^\d+$/.test(w) && !KNOWN.has(w) && w !== "scrap" && w !== "cancel" && w !== "undo" && w !== "ignore" && w !== "few")) return null;
    const has = (w) => words.includes(w), any = (ws) => ws.some(has);
    const onTheDay = /\bon the day\b/.test(plain);
    let what = field(has);
    if (has("undo") || (!what && /\b(scrap|cancel|ignore) (that|it|this|the last)\b|\bput (that|it) back\b|\btake (that|it) back\b|^(no )?go back$|\b(that was|that's) wrong\b/.test(plain))) return { kind: "undo" };
    if (has("scrap") || has("cancel") || has("ignore") || has("few") || what === "unclear") return null;

    // asked about "appointments" without saying which: worth checking, as there are two answers
    const vague = what === "appts" && !onTheDay && !has("gp") && !has("urgent") && !has("emergency");
    const read = (w) => (w === "appts" && vague ? { kind: "ask" } : { kind: "read", what: w });
    const asking = any(ASK) || /^(is|are) there\b|^(got|have we|do we have) any\b/.test(plain) || /\b(have|do|did|are|is) (we|there|you) \b|\bhave we got\b/.test(plain);
    if (what === "routineF2f" && (has("date") || has("next") || has("when") || has("when's"))) return { kind: "read", what: "routineDate" };
    if (/\bwhere are we (up )?(to|at)\b/.test(plain) && !what) return { kind: "read", what: "day" };
    if (/\b(less|more|fewer) than\b/.test(plain)) return null; // no exact figure
    if (vague && (has("make") || has("book") || has("see")) && !/\d/.test(plain)) return null; // someone wanting an appointment
    if (/\bwhat time\b/.test(plain)) return null;
    if (asking && has("off") && !has("left")) return null; // "one off SDA" heard as "what off SDA"
    if (asking) return what ? read(what) : any(ALL) && any(["many", "much"]) ? { kind: "read", what: "total" } : any(list("left day everything counts numbers count amount today at remaining got many much figures update status situation looking")) ? { kind: "read", what: "day" } : null;

    const numbers = [...new Set(words.filter((w) => /^\d+$/.test(w)).map(Number))];
    if (!what && onTheDay) what = "appts"; // "take two from on the day": the urgent ones, unless another count is named
    const sign = any(UP) ? 1 : any(DOWN) || /^\d+ from\b/.test(plain) ? -1 : any(WEAK_UP) ? 1 : 0;
    const changes = ["appts", "sda", "ea", "resp", "routineF2f"].includes(what);
    if (numbers.length > 1) return null; // "take one, no, two off": better to ask again than guess
    // "set EA to 5", "on the day is 50 now", "EA down to 5", "EA 5", "we've got 5 EA left", "no EA left"
    if (changes && numbers.length && !has("from") && (any(SET) || /\b(is|are|to|at) (now )?\d+\b/.test(plain) || (!sign && (/\b(ea|sda|hub|routine|appts|day|left|now) \d+( now| left| remaining)*$/.test(plain)
      || /\b\d+ (.*\b)?(left|remaining|free|available|spare|open)\b(?! up)/.test(plain) || /^(we've|we have|we|there's|there are) (still |only |now )?(got |have )?(only )?\d+ /.test(plain))))) return numbers[0] <= 300 ? { kind: "set", what, left: numbers[0], ...(any(SET) ? {} : { stated: true }) } : null;
    if (changes && !numbers.length && (/\b(no|none|nothing)\b.*\b(left|remaining)\b/.test(plain) || /\bnone (left|remaining)\b/.test(plain) || /\b(is|are|now) none( left| now)*$/.test(plain))) return { kind: "set", what, left: 0 };
    // "add twenty to routine" can be heard as "add 22 routine", so without a "to" it isn't safe to guess
    if (sign > 0 && numbers[0] > 20 && numbers[0] % 10 === 2 && !has("to")) return null;
    if (sign) {
      const n = numbers.length ? numbers[0] : any(["a", "an", "another", "single"]) ? 1 : 0;
      if (!what && /\b(it|that|them) (down |up )?to \d+$/.test(plain)) return null; // "take it to two" isn't two off
      if (!what && n >= 1 && n <= MOST && !any(ALL) && any(list("take off away add minus plus knock remove lose drop subtract deduct"))) return { kind: "which", step: sign * n }; // "take two off": from what?
      return changes && n >= 1 && n <= MOST ? { kind: "change", what, step: sign * n } : null;
    }
    // "9 EA appointments": there are nine, or nine have gone?
    if (changes && numbers[0] >= 1 && numbers[0] <= 300 && /^(ok |okay |right |so |just |only |now |still |it's |that's |i've got |we've )*\d+ (on )?(on the day |gp |urgent )?(ea|sda|hub|routine|gp|urgent|appts|on the day)( appts)?( on the day| today| now| please)*$/.test(plain)) return { kind: "either", what, left: numbers[0] };
    if (numbers.length) return null;
    if (onTheDay && !has("appts") && what === "appts") return { kind: "read", what: "day" };
    if (what) return read(what);
    return any(list("everything update status rundown summary breakdown")) || /\b(on the day|counts|numbers|figures)$|^all of (them|it)$/.test(plain) ? { kind: "read", what: "day" } : null;
  }

  // "how many EA and SDA are left": a question about several counts at once
  function several(text) {
    const words = text.split(" ");
    const named = ["ea", "sda", "hub", "routine", "urgent"].filter((f) => words.includes(f));
    if (named.length < 2 || /\d/.test(text)) return [];
    const each = named.map((f) => sentence(words.filter((w) => w === f || (w !== "and" && !named.includes(w))).join(" ")));
    return each.every((c) => c && c.kind === "read") ? each : [];
  }

  const alters = (c) => !!c && (c.kind === "change" || c.kind === "set");
  const tidy = (text) => TIDY.reduce((x, rule) => (typeof rule === "function" ? rule(x) : x.replace(rule[0], rule[1])), text.replace(/^\W*(hey |hi |ok |okay )?tracker\b[\s,.!:]*/, "")).replace(/\s+/g, " ").trim().replace(/^(hey )?tracker\b ?/, "");

  // Everything asked for, in order. Each is one of:
  // { kind: "read", what } | { kind: "change", what, step } | { kind: "set", what, left } | { kind: "undo" } | { kind: "help" }
  // or something to ask back: { kind: "ask" } (which appointments?) | { kind: "which", step } (change which count?)
  // | { kind: "either", what, left } (is that how many are left, or how many to take off?)
  // A "set" can also be `stated` ("9 EA left" rather than "set EA to 9") or need a `check` first.
  // Sentences that aren't commands are passed over ("Someone's cancelled. Add one back to EA.").
  function parse(said) {
    const text = String(said).toLowerCase().replace(/\be, a\b/g, "ea").replace(/\be ?accounts?\b/g, "ea count").replace(/\be\.\s?a\.?(?=\W|$)/g, "ea").replace(/\bs\.\s?d\.\s?a\.?(?=\W|$)/g, "sda").replace(/\bg\.\s?p\.?(?=\W|$)/g, "gp")
      .replace(/\b(a|hub|routine|day)\. (?=appointments?\b)/g, "$1 "); // "Nine A. Appointments left."
    if (/^\W*(eas|sdas),? \d+\W*$/.test(text)) return []; // "SDAs, 6" has lost whatever was said in the middle
    const found = text.split(/[.!?;](?=\s|$)/).flatMap((part) => {
      const whole = sentence(tidy(part));
      if (whole) return [whole];
      // "take one off EA and two off SDA": both, or neither
      const each = part.split(/\band\b|,/).map((p) => sentence(tidy(p)));
      if (each.length > 1 && each.every(alters)) return each;
      if (each.length > 1 && /\b(left|remaining)\b/.test(part)) { // "9 EA and 5 SDA left"
        const left = part.split(/\band\b|,/).map((p) => sentence(tidy(/\b(left|remaining)\b/.test(p) ? p : `${p} left`)));
        if (left.every((c) => c && c.kind === "set") && new Set(left.map((c) => c.what)).size === left.length) return left;
      }
      return several(tidy(part));
    });
    if (!found.some(alters)) { // a pause can be taken for a full stop: "Lose one. Resp hub."
      const whole = sentence(tidy(text));
      if (whole && alters(whole)) return [whole];
    }
    // the speech engine can repeat itself, and doing something twice is worse than doing it once
    return found.filter((c) => c.kind !== "either" || !found.some((o) => alters(o) && o.what === c.what)) // said again more clearly
      .filter((c, i, all) => !i || JSON.stringify(c) !== JSON.stringify(all[i - 1]));
  }

  // The answer to something the tracker asked back: which count, or yes or no. Only a short, plain
  // answer counts, so a new question or change isn't mistaken for one.
  const ANSWERS = new Set(list("on the day today today's urgent emergency ones one gp appts just only all of them it both total overall altogether everything whole lot in from off for to please ea sda hub routine um er oh i mean meant want that's that yes yeah yep yup correct right no nope wrong i'd like"));
  function answer(said) {
    const t = tidy(String(said).toLowerCase().replace(/[.!?,]+/g, " "));
    const words = t.split(" ").filter(Boolean);
    if (!words.length || words.length > 9 || words.some((w) => !ANSWERS.has(w))) return null;
    const has = (w) => words.includes(w);
    const day = has("urgent") || has("emergency") || has("gp") || has("day") || has("today") || has("today's"), all = has("both") || ALL.some(has);
    const named = field((w) => w !== "appts" && w !== "total" && w !== "all" && w !== "gp" && w !== "urgent" && w !== "emergency" && has(w));
    if (named) return day || all || named === "unclear" ? null : named;
    if (day !== all) return day ? "appts" : "total";
    if (day) return null;
    const yes = ["yes", "yeah", "yep", "yup", "correct", "right"].some(has), no = ["no", "nope", "wrong"].some(has);
    return yes !== no ? (yes ? "yes" : "no") : null;
  }

  // The answer to "set to 2, or take 2 off?": { way: "set" or "off", n }, or null. A different number is a correction.
  const EITHER = new Set(list("set it it's them that that's to left remaining there there's are we we've have has they they've got make change first second please yes just only take off away minus used use gone remove"));
  function either(said, asked) {
    const t = tidy(String(said).toLowerCase().replace(/[.!?,]+/g, " ")).replace(/\b(first|second) one\b/g, "$1").replace(/\bthe\b ?/g, "");
    const words = digits(t.split(" ").filter(Boolean)), numbers = words.filter((w) => /^\d+$/.test(w)).map(Number);
    if (!words.length || words.length > 7 || numbers.length > 1 || numbers[0] === 0 || words.some((w) => !EITHER.has(w) && !/^\d+$/.test(w))) return null;
    const any = (ws) => ws.some((w) => words.includes(w));
    const off = any(list("off away minus used use gone remove second")), take = any(["take"]), set = any(list("set left remaining make change first"));
    if ((off && set) || (take && set) || (take && !off && /\bto \d/.test(words.join(" ")))) return null; // "take it to two"
    const way = off || take ? "off" : set || any(list("have we've there's are it's that's got")) ? "set" : null;
    return way && { way, n: numbers.length ? numbers[0] : asked };
  }

  const wake = (said) => /^\W*(hey |hi |ok |okay )?tracker\b/i.test(said);

  // plainly a question about one count, so safe to answer without "Tracker"
  const question = (said, cmd) => (cmd.kind === "ask" || cmd.kind === "read") && cmd.what !== "day"
    && (/\b(how many|how much|what's|what is|what are|when's|when is)\b/i.test(said) || (/\b(counts?|numbers?|left)\b/i.test(said) && said.trim().split(/\s+/).length <= 5));

  window.TrackerVoice = { parse, wake, question, answer, either };
})();
