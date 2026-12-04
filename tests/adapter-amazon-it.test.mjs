// Il Conto extension: the Amazon.it adapter (adapters/amazon-it, ADR-1004), Amazon's
// one code for every store (tests/helpers/amazon-store.mjs), on its synthetic pages.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { adapter } from './helpers/harness-x4.mjs';
import { pathsSuite, storeSuite } from './helpers/amazon-store.mjs';

const store = adapter('amazon-it');

pathsSuite(store, adapter('amazon-ca'));

storeSuite(store, {
  currency: 'EUR',
  merchant: 'Amazon.it',
  receipts: [
    {
      "lines": [
        [
          "item",
          "Esempio Quaderno A5",
          "9.75"
        ]
      ],
      "taxes": [],
      "total": "9.75",
      "charged": "9.75",
      "tenders": []
    },
    {
      "lines": [
        [
          "item",
          "Moka Sintetica 3 tazze",
          "24.90"
        ],
        [
          "item",
          "Esempio Tazzine, set da 6",
          "12.99"
        ],
        [
          "fee",
          "Costi di spedizione",
          "4.99"
        ]
      ],
      "taxes": [
        "7.73 included"
      ],
      "total": "42.88",
      "charged": "42.88",
      "tenders": []
    }
  ],
  // Its synthetic site has no product pages: every item without a department.
  logs: ["Amazon.it: Your Payments lists no charges for this period", "Amazon.it: 3 product pages showed no department: their items have none", "Amazon.it: 1 orders' items, at the prices their page shows, don't make the order's own item subtotal (today's prices, another country's tax, or before tax): their lines share that subtotal, without a unit price", "Amazon.it: 1 orders were refunded in part or in full after they were paid: each receipt is the order as paid, the refund comes in as its own transaction"],
});
