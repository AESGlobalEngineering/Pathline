// What changed in each release, newest first. Shown once after Pathline
// updates (the versions since the one last run) and from Help → What's new.
// Add an entry here with every version bump in package.json.
'use strict';

module.exports = [
  {
    version: '1.6.28', date: '3 Dec 2026',
    added: [],
    fixed: [
      'Number fields take decimals as you type them: 0.05 no longer turns into 0 at the decimal point (Job page process settings and the material library).'
    ]
  },
  {
    version: '1.6.27', date: '3 Dec 2026',
    added: [
      'Materials: each cut process has a Start/stop gap (in its advanced settings), the same setting as on the Job page.'
    ],
    fixed: [
      'The start/stop gap is 0.07 mm from corners unless a cut process sets its own. A job-wide gap from older jobs is no longer used.'
    ]
  },
  {
    version: '1.6.26', date: '3 Dec 2026',
    added: [
      'The selection shows its area in mm² beside its size (on the bed and in the bar below it): the outlines less any shapes inside them, so a part with slots shows the material it is made of.'
    ],
    fixed: []
  },
  {
    version: '1.6.25', date: '2 Dec 2026',
    added: [
      'Help → Walkthrough: a guided tour of the Job page, one part at a time.',
      'Start/stop gap is a setting of each cut process (with Frequency and Passes) instead of Job settings, so it can be saved with the material.',
      'Middle mouse pans while the left button clicks or drags: select an object while panning, or pan while dragging one.'
    ],
    fixed: [
      'Changes made in the material library reach open jobs: their processes follow the material (settings changed for that job only are kept).',
      'Engraving times on Trotec lasers follow Pathline Run\'s model: only lines with artwork are counted, and each line\'s turn by speed, width and line spacing. Engraving was about a third too long.',
      'A machine reached without an IP address (through Pathline Monitor) shows the name of the computer it runs on instead of "No IP".'
    ]
  },
  {
    version: '1.6.24', date: '30 Nov 2026',
    added: [],
    fixed: [
      'Part edges: Send was sometimes blocked with "two on the same corner". A corner dragged onto a spot another corner reads now snaps to the nearest free corner, and after parts are moved or nested the four corners always read four different spots.'
    ]
  },
  {
    version: '1.6.23', date: '23 Nov 2026',
    added: [],
    fixed: [
      'Restart and install no longer stops with "Pathline Prepare is already open". Unsaved jobs are asked about first, then Pathline Prepare closes completely before the installer starts.'
    ]
  },
  {
    version: '1.6.22', date: '20 Nov 2026',
    added: [
      'Scale buttons beside Rotation (Objects): ×0.1, ×10 and Revert, which goes back to the size before scaling.',
      'Simulation: Job peak shows the hottest point of the whole job wherever the timeline is.'
    ],
    fixed: [
      'Cutting and plotting never run faster than 200 mm/s; engraving no faster than the machine\'s travel speed. The speed controls stop there and a process set faster runs at the limit.',
      'Part edges reads a box in the Registration marks colour when that process has a colour, else the cut lines; no choice to make. It is described as "4 Corners - Linear Only".',
      'Less text: explanations removed from the pages, dialogs, toasts and checks. The Queue tab only shows for a machine on the network.'
    ]
  },
  {
    version: '1.6.21', date: '20 Nov 2026',
    added: [
      'Send jobs from anywhere: sign in to your workshop\'s Pathline Monitor once, with the workshop password and the 6-digit code from an authenticator app (Google or Microsoft Authenticator), and add any of its machines. Pathline Prepare asks on its first start; after that it\'s under Setup → Machines → Add machine → Machines in your workshop.',
      'On the workshop network Pathline Prepare talks to a machine directly, as before. Anywhere else it goes through Pathline Monitor, where jobs are queued only: Start is pressed at the machine. Send and start queues the job and says so.',
      'A machine already set up on the workshop network is linked to the workshop by itself. Machines reached through Pathline Monitor show it on the Machines page.'
    ],
    fixed: []
  },
  {
    version: '1.6.20', date: '20 Nov 2026',
    added: [
      'Registration marks has five choices: Off, Position & rotation, Full linear, Non-linear and Part edges. The Mark type section is gone.',
      'Part edges always reads four printed corners and lines the job up full linear. Choose the box the camera reads: the cut lines (cut as normal) or a box drawn in the Registration marks colour (read, not cut).',
      'Part edges: drag any of the four corner Ls on the bed to read a different corner. It snaps to the nearest corner of a box.'
    ],
    fixed: [
      'The Move tab is gone from the Job page.'
    ]
  },
  {
    version: '1.6.19', date: '19 Nov 2026',
    added: [
      'Registration by part edges, for full printed sheets with no marks: Registration marks → Mark type → Part edges. The camera reads the printed corners of the parts at the corners of the sheet (top left, bottom left and top right, and bottom right with 4 parts) on their own cut lines, and the whole job is lined up to them. Parts must be rectangles (square or rounded corners). Nothing extra to draw. Print those corner parts with a sharp edge on the cut line, and put white card under clear material there. Needs Pathline Run updated to read printed edges.'
    ],
    fixed: []
  },
  {
    version: '1.6.18', date: '18 Nov 2026',
    added: [
      'Punching on plotters: a process\'s Processing mode can be Punch. The punch head strikes along each line every Punch space mm, or with Centre punch on, once in the centre of each closed shape. The strikes show as rings on the Job and Simulation pages and are counted in the estimate. A process on a tool head with "punch" in its name always punches. Punch processes have no speed setting (the head moves between strikes at travel speed), on the Job page or in materials. Needs Pathline Run updated to run punch jobs.',
      'Materials: a machine can be taken off a material with the × on its tab, and added again with Add machine. A material taken off a machine isn\'t offered for it on the Job page.'
    ],
    fixed: [
      'The origin can be set in Machine setup → Origin for every machine, not only simulated ones, and it stays set when Pathline reads the machine\'s settings (Pathline Run reports top left whatever the controller uses). The origin dot on the bed, the Simulation and the time estimate use it. Before, the dot was always top left.',
      'Tool head lists (materials, new process and the process panel) show the tool heads the machine has, not a fixed list of four.',
      'Frame sends the path and speed: from the top-right corner down, then left, up and right, at the machine\'s travel speed. The plotter framed very slowly before. Needs Pathline Run updated to use them.'
    ]
  },
  {
    version: '1.6.17', date: '18 Nov 2026',
    added: [
      'Several jobs can be open at once, a tab each under the app bar. New (Ctrl+N or +) and Open each open a new tab; a file that\'s already open comes to the front instead. Each tab keeps its own undo history, selection and zoom.',
      'Ctrl+Tab and Ctrl+Shift+Tab move between tabs; Ctrl+W or the × closes one (a middle-click does too). A tab with unsaved changes has a dot, and closing it asks first. Quitting asks about every tab with unsaved changes.'
    ],
    fixed: [
      'A material test grid no longer replaces the job you have open: it opens in a new tab.'
    ]
  },
  {
    version: '1.6.16', date: '18 Nov 2026',
    added: [
      'Plate corners now come from a box you draw: draw the plate\'s outline as a rectangle and give it the Registration marks colour, instead of using the sheet. Rounded corners are fine: the corner read is where the straight edges meet, and the radius is sent to Pathline Run with it.'
    ],
    fixed: [
      'A box (or any shape) set as a registration mark is no longer drawn filled bright white. Only printed dots are drawn solid, as the camera sees them; holes and plate outlines are outlines, and a click inside one picks what\'s inside, not the outline.'
    ]
  },
  {
    version: '1.6.15', date: '18 Nov 2026',
    added: [
      'Registration marks → Mark type: Printed dots, Holes or Plate corners. Holes are holes already cut through the plate, with white card under it; draw each as a circle the size of the hole, in the Registration marks colour. Plate corners are the plate\'s own corners on a white background: they come from the sheet (turn Sheet on and set it to the plate), and you choose 1, 2 or 3 corners. Needs Pathline Run 0.7.13 or later.',
      'Warnings: a hole this same job cuts (the camera reads it before cutting starts), plate corners without the sheet (blocks Send), and objects in the Registration marks colour that won\'t be read when the corners are. The job sheet and the marks menu say what to put under or around the plate.'
    ],
    fixed: [
      'Setup → Machines no longer shows a Mark type (Dot / Cross) that nothing used.'
    ]
  },
  {
    version: '1.6.14', date: '17 Nov 2026',
    added: [],
    fixed: [
      'Binary DXF files (AutoCAD\'s "Save as DXF, binary") now import. Before, they came in as errors.',
      'A line drawn twice, one copy on top of the other (common in older drawings), is now kept once, so the shape it belongs to closes properly and isn\'t cut twice.'
    ]
  },
  {
    version: '1.6.13', date: '16 Nov 2026',
    added: [],
    fixed: [
      'Engraving time on a Trotec was about 16 times too long (the Etch Calibration job showed 1 h 55 min; it is now 9 min 48 s). It now uses how the Q500 really engraves, as measured by Pathline Run: lines 0.048 mm apart at 500 DPI, each sweeping the island\'s full width plus 10 mm each side, with about 0.1 s to turn round. The thermal map follows, so engraving heats as fast as it really does.',
      'Cutting and travel time on a Trotec were up to about 10 % too long. Cuts are now timed the way Pathline Run times them (within about 1 % of the real Q500): curves as arcs at nearly full speed, corners slowing by their angle, and the head speeding up and slowing at the rate it really does. Travel uses Run\'s measured timing too. On three cutting jobs Prepare and Run now agree to within 1 %.'
    ]
  },
  {
    version: '1.6.12', date: '12 Nov 2026',
    added: [
      'Thermal map on sheet metal: shows where the sheet starts to bend from uneven heat, not where it melts. A hot area pushing against the cold sheet around it stays bent once it is about 123 °C hotter than the rest (0.9 mm stainless 304); a wide hot area on thin sheet bows sooner. The panel shows the hot area, the bending limit for it, how close the job comes and when.',
      'Thermal map → Marking spray (bare metal): metal marked through a marking spray takes far more of a CO2 beam (about 70 %, an estimate, against about 10 % bare). It is on by itself when the material\'s name or notes say spray or coated.'
    ],
    fixed: [
      'Thermal map: engraving now heats only while the beam is on, not while the head turns round past each end of a line. Engraving was shown far hotter than it is.',
      'Engraving: a shape drawn inside another engraved shape as a separate object (the lens of a magnifying glass, the inside of a frame) is now left unengraved, as a hole, on the Job page and on the machine. Before, both were filled.'
    ]
  },
  {
    version: '1.6.11', date: '10 Nov 2026',
    added: [
      'Add machine lists the machines on this network, so there\'s no IP address to look up: pick one and its address is filled in (Search again to look once more). Typing the address still works, for a machine on another part of the network.',
      'A machine that is given a new IP address by the network is followed to it automatically (once Pathline Run announces itself on the network).'
    ],
    fixed: []
  },
  {
    version: '1.6.10', date: '10 Nov 2026',
    added: [
      'A muted teal accent for what\'s selected or switched on: tabs, switches, sliders, checkboxes, the open process, progress and the play button. Red is kept for the buttons that act (Send to machine, Save, a dialog\'s main button), and marks on the bed stay black or white so they can\'t be mistaken for a drawing colour.'
    ],
    fixed: []
  },
  {
    version: '1.6.9', date: '10 Nov 2026',
    added: [],
    fixed: [
      'Print and cut: registration marks are always read top left, then bottom left, then top right (the cutting starts from the top right). On a full-bed job this also cuts about 2.5 m of travel.'
    ]
  },
  {
    version: '1.6.8', date: '10 Nov 2026',
    added: [
      'Job settings → Start/stop gap from corners: how far from a corner a closed cut starts and finishes, down to 0 (which may start on the corner). New jobs start with the last one chosen.',
      'On a laser with a head camera, the strips where registration marks can\'t go are shaded on the bed (cutting isn\'t limited there).'
    ],
    fixed: [
      'Print and cut: where marks can go now comes from the machine (Pathline Run\'s markArea, the Q500: x ≥ 26.9, y ≥ 3.5 mm), not from the camera offset alone, which put the limit at 41.7 mm. Marks are kept 2 mm inside it; marks further apart than it allows are reported as too big for print and cut on this machine.'
    ]
  },
  {
    version: '1.6.7', date: '10 Nov 2026',
    added: [
      'Print and cut: registration marks are checked against where the laser\'s head camera can reach (from the camera offset the machine reports). A mark out of reach is named with its edge and blocks Send; click the warning to move the whole job, marks and artwork together, just far enough. Marks further apart than the camera can reach are reported as too wide. While registration marks are on, the band the camera can\'t reach is shown on the bed.'
    ],
    fixed: []
  },
  {
    version: '1.6.6', date: '10 Nov 2026',
    added: [],
    fixed: [
      'Inside-first could cut a part\'s outline before the holes: with parts of the same size touching side by side, a part whose outline starts on the shared edge could count as a hole of its neighbour (the test for "inside" went either way on the edge, and rounding made one area a hair bigger). A shape now only counts as inside another when it fits within it, the other is clearly bigger, and its middle is inside.'
    ]
  },
  {
    version: '1.6.5', date: '6 Nov 2026',
    added: [],
    fixed: [
      'The Job page lagged on large jobs: every change waited for the full time estimate and for the whole job to be handed to the background. On a 4176-object job a nudge took nearly a second; now about 20 ms. The estimate is worked out in the background (the time updates a moment later), and quick edits in a row are handed over together (so they undo as one step).'
    ]
  },
  {
    version: '1.6.4', date: '5 Nov 2026',
    added: [],
    fixed: [
      'Print and cut: after reading the registration marks the head went back across the bed for the first cut (on the X8 job from the top-right mark to a part at the top left, 607 mm). Cutting now starts next to the last mark read.',
      'All insides cut a hole that sits inside another hole first wherever it was in the job; now it is cut just before the hole around it, and the holes are otherwise taken in the order that travels least. On the X8 job: travel 8.2 m → 7.8 m (All insides) and 6.5 m → 6.3 m (Off).'
    ]
  },
  {
    version: '1.6.3', date: '5 Nov 2026',
    added: [
      'The route travels as little as possible: order, start points and direction are chosen by travel distance, with a charge for every move so carrying straight on into the next cut always wins (it used to choose by travel time, which let long hops through). On the X8 job: 6 % less travel distance; the route between its 371 holes is within 1 % of the shortest possible.'
    ],
    fixed: []
  },
  {
    version: '1.6.2', date: '5 Nov 2026',
    added: [
      'The route search keeps improving the order until nothing gets quicker (it also moves single shapes and short chains to better places), and the start points of all closed cuts are chosen together for the whole route.'
    ],
    fixed: []
  },
  {
    version: '1.6.1', date: '5 Nov 2026',
    added: [
      'Parts are visited in the order that crosses the least gap between them (Per part), instead of by where their first hole is; the head leaves a part from its outline, which now faces the next part.'
    ],
    fixed: [
      'Open lines inside a part (e.g. a burst of crossing lines) counted as outside it: they were cut with the outline instead of with the holes, could come after the outline, and made the head zig-zag inside the part. They are now cut with the holes, before the outline.'
    ]
  },
  {
    version: '1.6.0', date: '5 Nov 2026',
    added: [
      'Travel is timed as the machine really moves: with the jerk limit a machine reports (the Trotec: 700 mm/s, 500 mm/s², 5000 mm/s³), every short hop costs about a third of a second, however fast the top speed. A machine that reports nothing is taken as that slow.',
      'The cut order keeps its rules (engraving before cutting out, inside-first as set, By process / Fastest / Ordered) and within them minimises travel time instead of distance: start points, direction and order are chosen by time, and a final pass removes detours.',
      'Per part: parts with no holes (e.g. touching squares) are cut as continuous lines instead of one by one. 48 touching squares go from 33 moves to 19.',
      'Simulation shows the number of moves between cuts and the travel figures used.'
    ],
    fixed: []
  },
  {
    version: '1.5.8', date: '4 Nov 2026',
    added: [],
    fixed: ['The Queue tab shows only the active queue: jobs waiting, running or paused. Finished, stopped and failed jobs are no longer listed (and Clear finished is gone).']
  },
  {
    version: '1.5.7', date: '4 Nov 2026',
    added: [
      'Thermal map: the material\'s colour (from its name, e.g. Clear or Black, or its swatch) changes how much of the beam it takes. It matters a lot on a fibre laser and only a little on CO2; the panel shows the colour used.'
    ],
    fixed: [
      'Registration marks were switched on (Full linear) by default for a new job on a machine with a camera, and when switching to one. They now always start off.',
      'With registration marks on, the Registration marks process sometimes didn\'t show (e.g. after choosing a material or a new job). It now always does, and keeps its colours when the material changes.',
      'The Registration marks process no longer has an Advanced section.'
    ]
  },
  {
    version: '1.5.6', date: '4 Nov 2026',
    added: [],
    fixed: ['Closed cuts start 0.1 mm from the corner (was 0.3 mm).']
  },
  {
    version: '1.5.5', date: '4 Nov 2026',
    added: [],
    fixed: ['Closed cuts start 0.3 mm from the corner (was 1 mm).']
  },
  {
    version: '1.5.4', date: '4 Nov 2026',
    added: [],
    fixed: [
      'Corners of squares melted whatever the power correction: a closed cut always started and finished on one of its corners, so that corner was cut twice from a standstill. Closed cuts now start 1 mm along a straight edge from the nearest corner (or on a curve), still on the side nearest the travel path; only a shape too small for that starts on a corner.'
    ]
  },
  {
    version: '1.5.3', date: '4 Nov 2026',
    added: [],
    fixed: [
      'A job that started as a test grid with 2 or more passes kept running the whole job that many times after its contents were replaced, with nothing on screen to say so. A job set to run more than once now shows it in the checks (click to open Job settings) and in the summary under the time.'
    ]
  },
  {
    version: '1.5.2', date: '4 Nov 2026',
    added: [
      'A test grid job with more than one pass now runs the whole grid, then the whole grid again (it used to do each square\'s passes back to back). The labels are engraved once.',
      'Job settings → Run the whole job ×N: repeats the whole job, all of it once before any of it again. The Simulation shows which round it\'s on.'
    ],
    fixed: []
  },
  {
    version: '1.5.1', date: '4 Nov 2026',
    added: [
      'Test grid: choose what it tests. Power × speed as before; Power correction × speed (how much the laser turns the power down where the head slows: the start of a cut, corners, the end; too little melts the start point); Frequency × power (cuts). Each square is a process with those two settings, the rest as the process has them, and Send sets just those two.'
    ],
    fixed: []
  },
  {
    version: '1.5.0', date: '4 Nov 2026',
    added: [
      'Material settings are kept on the machine (needs Pathline Run with material storage). Saving the library sends each machine its settings; connecting to a machine brings in newer settings and materials made on another computer. Deleted materials stay deleted.',
      'Test grid: Create job (was Engrave grid). Send puts the chosen square\'s settings into the process you pick from the list.'
    ],
    fixed: []
  },
  {
    version: '1.4.0', date: '3 Nov 2026',
    added: [
      'Pathline is now Pathline Prepare. Your machines, materials and settings come across by themselves.',
      'Processes have a drag handle (⠿): drag a process up or down, in Materials and on the Job page. (Holding ⋮ in Materials still works.)',
      'Test grid: set how many passes. Apply sets the passes as well as power and speed.',
      'New material group: Foam.',
      'Thermal map: choose the material right in the Simulation (it doesn\'t change the job\'s processes).',
      'Adding a real machine just asks for its IP address: the type, name and controller come from the machine.'
    ],
    fixed: []
  },
  {
    version: '1.3.2', date: '2 Nov 2026',
    added: ['Fill copies can be nested: Layout → Nested packs the copies, turning them 90° where that fits more than a straight grid. Grid is still there.'],
    fixed: []
  },
  {
    version: '1.3.1', date: '2 Nov 2026',
    added: [
      'Nest and Fill are one tool: Nest & fill in the toolbar (and Arrange → Nest & fill). Choose Nest parts or Fill copies; both use the same area, spacing and margin.',
      'Adding a real machine asks it whether it is a laser or a plotter, and takes its name from it. If it can\'t be reached, you choose the type.'
    ],
    fixed: []
  },
  {
    version: '1.3.0', date: '29 Oct 2026',
    added: [
      'Overlapping lines are merged automatically: where parts share an edge, or a line is drawn twice, it is cut once (within one process).',
      'Fastest follows "Cut inside shapes first": Per part finishes each part before the next, All insides cuts every hole before any outline, Off cuts in whatever order is quickest.'
    ],
    fixed: ['Fastest could treat a part as sitting inside its own centred hole.']
  },
  {
    version: '1.2.9', date: '29 Oct 2026',
    added: ['Fastest cut order can engrave before or after cutting, part by part, but never inside a part that has already been cut out.'],
    fixed: []
  },
  {
    version: '1.2.8', date: '29 Oct 2026',
    added: [
      'Cut order is now By process, Fastest or Ordered. By process runs the processes in the order they are listed; Fastest runs them in whichever order is quickest; Ordered reads registration marks, then engraves, then cuts, one whole pass at a time.',
      'Reorder a material\'s processes by pressing and holding the ⋮ button, then dragging the row up or down.',
      'A machine whose HMI answers but whose controller is off shows Connected · machine offline.',
      'Adding a machine: Real or Simulated, Laser or Plotter. Only a simulated machine is named here.',
      'Removed hints from the machine header, the Add machine window and the Simulation page.'
    ],
    fixed: []
  },
  {
    version: '1.2.7', date: '29 Oct 2026',
    added: [
      'A simulated machine\'s controller is picked from the real types (Trotec, Ruida, Other).',
      'Engrave resolution is picked from 100, 300, 500 or 1000 DPI, in Materials and in the job\'s process settings.',
      'A new material starts with one cut (Cut contour) and one engrave (Engrave fill); a plotter material starts with one knife cut.',
      'Tidier machine header: test connection and refresh are icons (hover for their names) beside the latency and the last sync time.',
      'Only a simulated machine can be renamed; a real machine takes its name from its HMI.',
      '"Simulated, for testing" is now just "Simulated".',
      'Removed the Open HMI button.'
    ],
    fixed: []
  },
  {
    version: '1.2.6', date: '29 Oct 2026',
    added: [
      'Machine settings refresh by themselves: on first contact with a machine, every time Pathline opens, and every 5 minutes. Refresh from machine still works any time.',
      'A machine\'s name comes from its HMI as well (the name box shows it and is set on the HMI).'
    ],
    fixed: ['Turning on the thermal map in Simulation broke the page when the job had no material. It now asks you to pick a material.']
  },
  {
    version: '1.2.5', date: '29 Oct 2026',
    added: [
      'Pathline also checks for updates every 5 minutes while it\'s open, not only when it starts. An update you\'ve said Later to isn\'t offered again until the next start.',
      'After an update, Pathline shows what\'s new and what\'s fixed (this window). Help → What\'s new shows it any time.'
    ],
    fixed: []
  },
  {
    version: '1.2.4', date: '29 Oct 2026',
    added: ['Arrays can be edited: select any part of an array (the original or a copy) and choose Array to change its columns, rows or gaps. 1 × 1 removes the copies.'],
    fixed: ['Changing an array added a second set of copies on top of the first instead of replacing it.']
  },
  {
    version: '1.2.3', date: '29 Oct 2026',
    added: ['The checks warn when objects belong to a process whose output is off, and the Objects list marks them "not sent".'],
    fixed: ['Imported objects couldn\'t be selected or moved when their colour belonged to a process with output off (for example ACI 7, the plotter Pen).']
  },
  {
    version: '1.2.2', date: '29 Oct 2026',
    added: ['Report a bug asks where to save the report (one .zip with a screenshot and the job), then offers Report on GitHub: a filled-in issue for the Pathline developers.'],
    fixed: ['Importing several drawings at once could place some on top of others. Each now goes in free space; one that doesn\'t fit goes on the next plotter bed or beside the laser bed.']
  },
  {
    version: '1.2.1', date: '29 Oct 2026',
    added: [
      'Updates ask first: nothing downloads until you choose Download and install, the download shows a progress bar, and it installs only when you choose Restart and install.',
      'Simulated machines have a controller type (Trotec, Ruida or Other).'
    ],
    fixed: []
  },
  {
    version: '1.2.0', date: '29 Oct 2026',
    added: ['Simulated machines, for testing: Setup → Machines → Add machine → Simulated. No connection (jobs are saved as files); set the bed, speeds and features yourself.'],
    fixed: ['A new job with no material started with five built-in processes. It now starts with none.']
  },
  {
    version: '1.1.0', date: '29 Oct 2026',
    added: [
      'Nesting for lasers and plotters (Arrange → Nest parts): packs parts to use as little material as possible, turning them 90° where that fits better.',
      'Test grid in Materials uses your own range: low and high power and speed, and the number of divisions.',
      'Engrave direction (top down, bottom up or fastest) and one-way scanning, per process.',
      'Bug and crash reports, and Help → Check for updates. Pathline checks GitHub for new versions when it opens.',
      'New look: Path red, light and dark themes (Preferences), a grey bed in dark mode, and black (ACI 7) shown as white on it.'
    ],
    fixed: [
      'Registration marks inside a part couldn\'t be selected after ungrouping.',
      'The Simulation page now has the same zoom controls as the Job page.',
      'Removed: preset machines and materials, Power ratio, and Go to / Set origin.'
    ]
  }
];
