// The passwords and API keys the functions use. They are plain environment
// variables from .env.ck-app-database, a file that is never committed
// (this repository is public), and not Secret Manager secrets, which are
// billed for every stored version. See README.md, Deploying.
import { defineString } from 'firebase-functions/params'

export const CREDENTIALS = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'SENDER_EMAIL', 'AWS_REGION']

// Declared without a default, so a deploy asks for a missing one (or fails,
// when it cannot ask) instead of shipping functions that cannot send mail.
// The code reads them from process.env.
CREDENTIALS.forEach((name) => defineString(name, { description: 'See firebase/students/README.md, Deploying.' }))

// `secrets` of the functions that used Secret Manager before. The empty list
// has to be there: without the option a deploy leaves the function's old
// secrets bound, and they clash with the variables of the same name.
export const NO_SECRETS = []
