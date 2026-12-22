// Copy this to data/sites.js and put your own practices in it. data/sites.js isn't kept in Git.
// Figures and dates aren't kept here: they live in the database, and months are worked out from the
// calendar. A new site starts with the targets below, and can then change its own on the Targets page.
window.TRACKER_CONFIG = {
  sites: [
    // `id` is stored with every figure, so don't change it once it's in use. `mark` is the short name on the logo.
    { id: "north", name: "Example North Surgery", mark: "EN" },
    // mondayRoutineToWednesday: takes no routines on Mondays, so a Monday's 2-week routine count runs on to that Wednesday
    { id: "south", name: "Example South Surgery", mark: "ES", mondayRoutineToWednesday: true },
  ],
  // where the Windows app finds the shared figures
  apiBase: "https://your-project.pages.dev",
  appDownload: true, // the built app is published with the site
  // the working day, the same at every site
  dayStart: "08:00",
  dayEnd: "18:30",
  defaultTargets: {
    sdaF2F: 1, sda48: 4, eaPerDay: 5, eaTue: 10, routineDays: 14, apptsMon: 100,
    apptsOther: 50, amberBand: 5, respHub: 5, totalMon: 100, totalOther: 60,
  },
};
