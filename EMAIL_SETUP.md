# Email Configuration Guide

## Setting Up Email Notifications

To enable email notifications when jobs complete or fail, you need to configure the `EMAIL_TRANSPORT_JSON` environment variable.

### Step 1: Create a `.env` file

Create a `.env` file in the root directory of your project (same level as `package.json`).

### Step 2: Configure Email Transport

Add the `EMAIL_TRANSPORT_JSON` variable to your `.env` file. This should be a JSON string containing your email service configuration.

#### For Gmail (Recommended)

```env
EMAIL_TRANSPORT_JSON={"service":"gmail","auth":{"user":"your-email@gmail.com","pass":"your-app-password"}}
EMAIL_FROM="Video Pipeline <your-email@gmail.com>"
```

**Important for Gmail:**
1. Enable 2-factor authentication on your Google account
2. Generate an App Password: https://myaccount.google.com/apppasswords
3. Use the App Password (not your regular password) in the config

#### For SMTP (Gmail)

```env
EMAIL_TRANSPORT_JSON={"host":"smtp.gmail.com","port":465,"secure":true,"auth":{"user":"your-email@gmail.com","pass":"your-app-password"}}
EMAIL_FROM="Video Pipeline <your-email@gmail.com>"
```

#### For Outlook/Hotmail

```env
EMAIL_TRANSPORT_JSON={"host":"smtp-mail.outlook.com","port":587,"secure":false,"auth":{"user":"your-email@outlook.com","pass":"your-password"}}
EMAIL_FROM="Video Pipeline <your-email@outlook.com>"
```

#### For Custom SMTP Server

```env
EMAIL_TRANSPORT_JSON={"host":"smtp.example.com","port":587,"secure":false,"auth":{"user":"username","pass":"password"}}
EMAIL_FROM="Video Pipeline <your-email@example.com>"
```

### Step 3: Restart the Server

After updating your `.env` file, restart the Node.js server:

```bash
npm run server
```

### Step 4: Verify Configuration

When the server starts, you should see one of these messages:

- ✅ `[EmailService] Email transporter initialized successfully` - Configuration is correct
- ⚠️ `[EmailService] EMAIL_TRANSPORT_JSON not set` - You need to add the configuration
- ❌ `[EmailService] Failed to parse EMAIL_TRANSPORT_JSON` - Check your JSON format

### Troubleshooting

1. **Emails not sending:**
   - Check server console for error messages
   - Verify your email credentials are correct
   - For Gmail, ensure you're using an App Password, not your regular password
   - Check that the email address in the job matches a valid email format

2. **JSON parsing errors:**
   - Make sure the JSON is properly formatted
   - Use single quotes around the entire JSON string in `.env` file
   - Escape any special characters if needed

3. **Check email logs:**
   - Email events are logged to `data/email.log`
   - Check this file to see if emails were attempted and their status

### Example `.env` file

```env
PORT=3001
NODE_ENV=development
EMAIL_TRANSPORT_JSON={"service":"gmail","auth":{"user":"your-email@gmail.com","pass":"your-app-password"}}
EMAIL_FROM="Video Pipeline <your-email@gmail.com>"
```

### Notes

- The `.env` file should NOT be committed to git (it's already in `.gitignore`)
- Keep your email credentials secure
- For production, consider using environment variables from your hosting platform instead of a `.env` file

