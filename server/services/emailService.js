import fs from 'fs'
import path from 'path'
import nodemailer from 'nodemailer'
import { storagePaths, ensureDataDir } from './storage.js'

let transportConfig = null
let transporter = null
let configError = null

// Parse EMAIL_TRANSPORT_JSON if provided
try {
  const emailTransportJson = process.env.EMAIL_TRANSPORT_JSON
  if (emailTransportJson && emailTransportJson.trim().length > 0) {
    // Remove surrounding quotes if present (from .env file)
    let jsonString = emailTransportJson.trim()
    if ((jsonString.startsWith('"') && jsonString.endsWith('"')) ||
        (jsonString.startsWith("'") && jsonString.endsWith("'"))) {
      jsonString = jsonString.slice(1, -1)
    }
    transportConfig = JSON.parse(jsonString)
    transporter = nodemailer.createTransport(transportConfig)
    console.log('[EmailService] Email transporter initialized successfully')
  } else {
    console.warn('[EmailService] EMAIL_TRANSPORT_JSON not set. Email notifications will be disabled.')
    console.warn('[EmailService] To enable emails, set EMAIL_TRANSPORT_JSON in your .env file.')
    console.warn('[EmailService] Example format: EMAIL_TRANSPORT_JSON=\'{"service":"gmail","auth":{"user":"your-email@gmail.com","pass":"your-app-password"}}\'')
  }
} catch (error) {
  configError = error.message
  console.error('[EmailService] Failed to parse EMAIL_TRANSPORT_JSON:', error.message)
  console.error('[EmailService] Raw value:', process.env.EMAIL_TRANSPORT_JSON)
  console.error('[EmailService] Please check your .env file format.')
}

export function isEmailEnabled() {
  return Boolean(transporter)
}

export function getEmailConfigStatus() {
  if (transporter) {
    return { enabled: true, error: null }
  }
  if (configError) {
    return { enabled: false, error: `Configuration error: ${configError}` }
  }
  return { enabled: false, error: 'EMAIL_TRANSPORT_JSON not configured' }
}

export async function sendJobEmail({ to, subject, text }) {
  if (!transporter) {
    throw new Error('Email transport not configured')
  }
  try {
    const info = await transporter.sendMail({
      from: process.env.EMAIL_FROM || 'no-reply@example.com',
      to,
      subject,
      text,
    })
    console.log(`[EmailService] Email sent successfully to ${to}:`, info.messageId)
    return info
  } catch (error) {
    console.error(`[EmailService] Failed to send email to ${to}:`, error.message)
    throw error
  }
}

export function logEmail(event) {
  try {
    ensureDataDir()
    const logEntry = `${new Date().toISOString()} ${JSON.stringify(event)}\n`
    fs.appendFileSync(storagePaths.emailLog, logEntry, 'utf-8')
  } catch (error) {
    console.error('[Email] Failed to log email event:', error.message)
  }
}

