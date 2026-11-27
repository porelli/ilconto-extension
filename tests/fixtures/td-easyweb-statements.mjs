// SPDX-License-Identifier: AGPL-3.0-or-later
// Synthetic TD eStatements as ctx.pdf.read answers them, laid out as
// content/td.js's parsers expect: no real statement. They are also the PDFs
// TD's synthetic site serves (adapters/td-easyweb/pages, written by
// tests/statement-pdfs.test.mjs).

/** A savings statement, in the 'cells' layout (content/td.js's cell parser). */
export const SAVINGS = { pages: [
    { page: 1, rows: [
      {"y": 40, "cells": [{"x": 40, "end": 160, "text": "Statement of Account"}]},
      {"y": 55, "cells": [{"x": 40, "end": 150, "text": "SYNTHETIC SAVINGS"}]},
      {"y": 90, "cells": [{"x": 380, "end": 500, "text": "AUG 29/26 - SEP 30/26"}]},
      {"y": 200, "cells": [{"x": 40, "end": 95, "text": "Description"}, {"x": 250, "end": 300, "text": "Withdrawals"}, {"x": 330, "end": 370, "text": "Deposits"}, {"x": 400, "end": 420, "text": "Date"}, {"x": 470, "end": 510, "text": "Balance"}]},
      {"y": 215, "cells": [{"x": 40, "end": 123.2, "text": "STARTING BALANCE"}, {"x": 401, "end": 424, "text": "AUG29"}, {"x": 470, "end": 510, "text": "9,000.00"}]},
      {"y": 222, "cells": [{"x": 40, "end": 102.4, "text": "OPEN ACCOUNT"}, {"x": 350, "end": 370, "text": "0.00"}, {"x": 401, "end": 424, "text": "AUG29"}]},
      {"y": 230, "cells": [{"x": 40, "end": 97.2, "text": "TFR-FR 0000"}, {"x": 340, "end": 370, "text": "300.00"}, {"x": 401, "end": 424, "text": "SEP02"}, {"x": 470, "end": 510, "text": "9,300.00"}]},
      {"y": 245, "cells": [{"x": 40, "end": 92.0, "text": "SVC CHARGE"}, {"x": 280, "end": 300, "text": "2.50"}, {"x": 401, "end": 424, "text": "SEP15"}]},
      {"y": 260, "cells": [{"x": 40, "end": 148, "text": "SVC CHARGE MONTHLY"}, {"x": 275, "end": 300, "text": "12.50"}, {"x": 401, "end": 424, "text": "SEP15"}, {"x": 470, "end": 510, "text": "9,285.00"}]},
      {"y": 760, "cells": [{"x": 40, "end": 90, "text": "Page 1 of 2"}]},
    ] },
    { page: 2, rows: [
      {"y": 100, "cells": [{"x": 40, "end": 95, "text": "Description"}, {"x": 250, "end": 300, "text": "Withdrawals"}, {"x": 330, "end": 370, "text": "Deposits"}, {"x": 400, "end": 420, "text": "Date"}, {"x": 470, "end": 510, "text": "Balance"}]},
      {"y": 115, "cells": [{"x": 40, "end": 81.6, "text": "INTEREST"}, {"x": 350, "end": 370, "text": "7.18"}, {"x": 401, "end": 424, "text": "SEP30"}, {"x": 470, "end": 510, "text": "9,292.18"}]},
      {"y": 130, "cells": [{"x": 275, "end": 300, "text": "15.00"}, {"x": 340, "end": 370, "text": "307.18"}]},
      {"y": 160, "cells": [{"x": 40, "end": 120, "text": "Fees"}, {"x": 290, "end": 300, "text": "0"}]},
      {"y": 760, "cells": [{"x": 40, "end": 90, "text": "Page 2 of 2"}]},
    ] },
  ] };

/** A Visa statement, in the 'lines' layout (content/td.js's card parser). */
export const VISA = { pages: [
    { page: 1, lines: [
      "TD SYNTHETIC VISA",
      "STATEMENT PERIOD: September 09, 2026 to October 08, 2026",
      "PREVIOUS STATEMENT BALANCE $17.30",
      "TRANSACTION POSTING",
      "DATE DATE ACTIVITY DESCRIPTION AMOUNT($)",
      "SEP 09 SEP 09 -$17.30 PAYMENT - THANK YOU",
      "SEP 09 SEP 10 $12.00 COBALT CAFE",
      "VANCOUVER BC",
      "SEP 12 SEP 14 $61.45 LUMEN PHARMACY",
      "1 OF 2",
    ] },
    { page: 2, lines: [
      "TRANSACTION POSTING",
      "SEP 20 SEP 21 -$5.00 COBALT CAFE REFUND",
      "NEW BALANCE $68.45",
      "CALCULATING YOUR BALANCE",
      "Previous Statement Balance $17.30",
      "2 OF 2",
    ] },
  ] };
