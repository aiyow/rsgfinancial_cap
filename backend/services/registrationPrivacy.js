import { z } from 'zod';

const version = '2026-11-30-v4';

export const registrationPrivacyFields = {
  privacyNoticeVersion: z.literal(version, { error: 'Open the current Data Privacy Notice before submitting.' }),
  privacyAcknowledged: z.literal(true, { error: 'Acknowledge the Data Privacy Notice before submitting.' }),
};

export function registrationPrivacyNotice() {
  const controller = process.env.REGISTRATION_PRIVACY_CONTROLLER?.trim() || 'The condominium administration';
  const contact = process.env.REGISTRATION_PRIVACY_CONTACT?.trim() || 'Contact the condominium office for the designated privacy contact.';
  return {
    version,
    sections: [
      { heading: 'Who handles your information', text: `${controller} uses ReSiDens to manage resident registration and unit access. ${contact}` },
      { heading: 'What we collect and why', text: 'We use your email for verification and sign-in, and your name and unit details to set up your account. Standard registration collects one ID image or supporting document so the condo office can verify your identity and connection to the unit. Invited residents do not upload proof.' },
      { heading: 'Who can see the proof', text: 'Your upload is held in encrypted storage while it is scanned for unsafe content. After it passes the scan, authorized Admin staff can access it for verification and resident record review. Access is recorded.' },
      { heading: 'Text preview for Admin review', text: 'When enabled, ReSiDens reads text from proof images to help Admin review your application. The preview is kept temporarily in memory. The system does not save the extracted text or use it to approve applications automatically.' },
      { heading: 'How long we keep it', text: 'When Admin rejects an application, ReSiDens deletes the pending account and proof from the active system. A separate record of the registration decision stays in the Activity Log. Approved proof stays with your resident record until the account is permanently deleted after unassignment.' },
      { heading: 'Your privacy rights', text: 'Contact the condo privacy lead to ask about the information we hold, request access or correction, raise an objection, or ask about deletion and backup retention. You may also contact the Philippine National Privacy Commission.' },
    ],
  };
}
