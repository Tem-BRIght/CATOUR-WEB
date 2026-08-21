#!/usr/bin/env node
/**
 * create_admin.js
 *
 * Usage:
 * 1. Place your Firebase service account JSON as `service-account.json` next to this script.
 * 2. Run: `node create_admin.js <UID> [email] [firstName] [surname] [role]`
 *
 * Example:
 *   node create_admin.js some-uid admin@example.com Admin First admin
 */

const admin = require('firebase-admin');
const fs = require('fs');
const path = require('path');

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.error('Usage: node create_admin.js <UID> [email] [firstName] [surname] [role]');
    process.exit(2);
  }

  const [uid, email = 'admin@example.com', firstName = 'AdminFirst', surname = 'AdminLast', role = 'admin'] = args;
  const saPath = path.join(__dirname, 'service-account.json');
  if (!fs.existsSync(saPath)) {
    console.error('Missing service-account.json in scripts/. Place your Firebase service account JSON at:', saPath);
    process.exit(2);
  }

  const serviceAccount = require(saPath);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
  const db = admin.firestore();

  const now = new Date().toISOString();
  const docRef = db.collection('admins').doc(uid);
  await docRef.set({
    uid,
    email,
    firstName,
    surname,
    displayName: `${firstName} ${surname}`,
    role, // 'admin' or 'super-admin'
    status: 'active',
    createdAt: now,
    updatedAt: now,
  }, { merge: true });

  console.log(`Admin document written at admins/${uid}`);
  process.exit(0);
}

main().catch(err => {
  console.error('Error creating admin:', err);
  process.exit(1);
});
