'use strict';
/** tests/bank-signoff-net-before.realstack.cjs - lane BNK-new-4: tests/bank-signoff-net.realstack.cjs again on the schema WITHOUT the b937 columns (what live runs until the owner has run b937). Same cases, same hand figures. CARD 16-finance/bank-recon */
process.env.NET_SCHEMA = 'before';
require('./bank-signoff-net.realstack.cjs');
