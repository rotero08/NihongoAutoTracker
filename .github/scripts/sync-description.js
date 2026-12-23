import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';
import { fileURLToPath } from 'url';

// Manually define __dirname for ES modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Helper definitions for logging
const log = (...args) => console.log(...args);
const error = (...args) => console.error(...args);

// AMO renders only basic Markdown, so headings become bold lines and rules are dropped.
const forAmo = (markdown) => markdown
    .replace(/^#{1,6}[ \t]+(.+)$/gm, '**$1**')
    .replace(/^---+[ \t]*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

// Generate JWT for authentication with Firefox AMO API
function generateToken(issuer, secret) {
    const issuedAt = Math.floor(Date.now() / 1000);
    const payload = {
        iss: issuer,
        jti: Math.random().toString(),
        iat: issuedAt,
        exp: issuedAt + 300, // Valid for 5 minutes
    };
    return jwt.sign(payload, secret, { algorithm: 'HS256' });
}

async function run() {
    const issuer = process.env.AMO_JWT_ISSUER;
    const secret = process.env.AMO_JWT_SECRET;
    const addonId = process.env.AMO_ADDON_ID;

    if (!issuer || !secret || !addonId) {
        error("Missing required environment variables.");
        process.exit(1);
    }

    // Read the store-specific description file instead of the main README.md
    // to ensure formatting remains clean on the store page.
    const descriptionPath = path.resolve(__dirname, '../../STORE_DESCRIPTION.md');

    if (!fs.existsSync(descriptionPath)) {
        error(`Store description file not found at: ${descriptionPath}`);
        process.exit(1);
    }

    let content = fs.readFileSync(descriptionPath, 'utf-8');

    // AMO store page description limit is 3000 characters. 
    if (content.length > 3000) {
        log("Description is longer than 3000 characters. Truncating to fit AMO guidelines...");
        content = content.substring(0, 2995) + '...';
    }

    const privacyPath = path.resolve(__dirname, '../../PRIVACY.md');
    const privacy = forAmo(fs.readFileSync(privacyPath, 'utf-8'));

    const token = generateToken(issuer, secret);

    // Update listing details on AMO via PATCH requests
    async function patch(endpoint, body, what) {
        log(`Updating the ${what} on Firefox AMO...`);
        const response = await fetch(`https://addons.mozilla.org/api/v5/addons/addon/${addonId}/${endpoint}`, {
            method: 'PATCH',
            headers: {
                'Authorization': `JWT ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body)
        });

        if (!response.ok) {
            const errData = await response.text();
            error(`Failed to update the ${what} (HTTP ${response.status}):`, errData);
            process.exit(1);
        }
        log(`Successfully updated the ${what}.`);
    }

    await patch('', { description: { 'en-US': content } }, 'store page description');
    await patch('eula_policy/', { privacy_policy: { 'en-US': privacy } }, 'privacy policy');
}

run().catch(err => {
    error("Description sync failed with error:", err);
    process.exit(1);
});