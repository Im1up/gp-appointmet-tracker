# Every reply the app can say, as {what app.js sends: how it's spoken}. A reply is made of one or
# more of these in a row; if any part is missing, the app reads the whole reply in a Windows voice.
# After changing the wording in app.js (doVoice), change it here too and run record.py again.
ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split()
TENS = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split()
ORDINALS = ("first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth "
            "seventeenth eighteenth nineteenth twentieth twenty-first twenty-second twenty-third twenty-fourth twenty-fifth twenty-sixth "
            "twenty-seventh twenty-eighth twenty-ninth thirtieth thirty-first").split()
MONTHS = "January February March April May June July August September October November December".split()
DAYS_IN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]


def words(n):
    if n < 20:
        return ONES[n]
    if n < 100:
        return TENS[n // 10] + (f"-{ONES[n % 10]}" if n % 10 else "")
    return f"{ONES[n // 100]} hundred" + (f" and {words(n % 100)}" if n % 100 else "")


def key(text):
    """The same tidying as `words` in replies.rs: lower case, no punctuation."""
    return " ".join("".join(c if c.isalnum() else "" if c in "'’" else " " for c in text.lower()).split())


def replies():
    out = {}

    def add(sent, spoken=None):
        out[key(sent)] = spoken or sent

    def counts(top, one, many):
        for n in range(top + 1):
            tail = one if n == 1 else many
            add(f"{n or 'No'} {tail}", f"{words(n).capitalize() if n else 'No'} {tail}.")

    counts(160, "GP appointment left", "GP appointments left")
    for name in ("S D A", "E A", "respiratory hub"):
        counts(60, f"{name} left", f"{name} left")
    counts(100, "E A left in total", "E A left in total")
    counts(200, "left in total", "left in total")
    del out["no left in total"]
    add("No appointments left in total.")
    counts(300, "routine appointment left", "routine appointments left")
    for n in (1, 2, 3, 4, 6):
        s = f"{words(n)} week{'' if n == 1 else 's'}"
        add(f"{n} weeks ahead", f"{s.capitalize()} ahead.")
        add(f"over the next {n} weeks", "Over the next week." if n == 1 else f"Over the next {s}.")
    for n in range(1, 21):
        add(f"{n} taken off", f"{words(n).capitalize()} taken off.")
        add(f"{n} added", f"{words(n).capitalize()} added.")
    # the full list, or checking a figure: a name, then its number
    for name in ("GP appointments", "S D A", "E A", "Respiratory hub", "Routine appointments"):
        add(name, f"{name},")
    for n in range(161):
        add(str(n), f"{words(n).capitalize() if n else 'None'}.")
    for d in "Monday Tuesday Wednesday Thursday Friday Saturday Sunday".split():
        add(f"The next routine date is {d}", f"The next routine date is {d},")
    for m, month in enumerate(MONTHS):
        for d in range(1, DAYS_IN[m] + 1):
            add(f"{d} {month}", f"The {ORDINALS[d - 1]} of {month}.")
    for name in ("GP appointments", "S D A", "E A", "respiratory hub", "routine appointments", "the E A total", "the total", "all routine"):
        add(f"There's no figure for {name} yet.")
    for s in ("On the day, or all?", "Which one?", "Set to that, or take off?", "Is that right?", "Undone.", "Not changed.", "There's no voice change to undo.", "The practice is closed today.", "There's no next routine date yet.",
              "There are no figures for today yet.", "That would be more than there were to start with.", "Sorry, I didn't catch that.",
              "Something went wrong. Check the count.", "The microphone isn't available.",
              "This computer isn't connected, so that may be out of date.",
              "Try: appointment count. Or, current appointments minus three. Or, what's the current amount on the day."):
        add(s)
    return out


if __name__ == "__main__":
    print(len(replies()), "replies")
