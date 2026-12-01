export type PolicyKind = 'terms' | 'privacy'

export const aimsPolicies = {
  "terms": {
    "title": "Terms and Conditions",
    "updated": "December 2, 2026",
    "sections": [
      {
        "title": "Using AIMS",
        "body": "AIMS supports the CITC internship program at USTP Cagayan de Oro. Guests can browse companies accepting interns. Sign in with your assigned account to use student or staff features. Placement, deployment and completion depend on the applicable university requirements and approvals."
      },
      {
        "title": "Accounts and security",
        "body": "Coordinators create student accounts by importing the program roster. Use your own account and replace any initial password with a private password. Keep passwords and one-time codes private, sign out on shared devices and report suspected misuse to the AIMS administrator."
      },
      {
        "title": "Applications and deployment",
        "body": "Submit the application attachments requested in AIMS. Your coordinator prepares the school Letter of Intent and Endorsement and routes it for the required signatures before sending it to the company. Before deployment, the coordinator checks the verified company Acceptance Letter, applicable requirements and the company’s Memorandum of Agreement (MOA). Attendance opens on your confirmed start date after deployment approval."
      },
      {
        "title": "Documents and review",
        "body": "Upload complete, readable files for the requested requirement. Submit records you are authorized to share and follow the deadlines shown in AIMS. Text extraction can assist document review, including by flagging a possible mismatch. Signature and authenticity checks remain the responsibility of the authorized reviewers. If you replace an approved document, the approved copy stays current during review and submitted application attachments keep their original version."
      },
      {
        "title": "Attendance and journals",
        "body": "Record your own work times and breaks and provide the requested photo and location when recording attendance. Use absence or time-correction requests as applicable. Report capture problems or inaccurate records to your coordinator. Submit your journals and follow up on review feedback."
      },
      {
        "title": "Completion and records",
        "body": "Only attendance approved through the required company and coordinator reviews counts toward internship hours. Completion also depends on applicable requirements, company evaluation and confirmation, and final coordinator approval. Use AIMS to view your completion status and certificate when available. Official grades are handled through USTP PRISM."
      },
      {
        "title": "Responsible use and help",
        "body": "Access and share records only as your role permits. Keep company and student records confidential. Check AIMS and your coordinator’s instructions for deadlines and decisions. After a connection failure, check the relevant record before resubmitting. Contact your coordinator for internship questions or the AIMS administrator for account help."
      }
    ]
  },
  "privacy": {
    "title": "Privacy Policy",
    "updated": "December 2, 2026",
    "sections": [
      {
        "title": "Scope and guest browsing",
        "body": "This notice covers AIMS on web and mobile. Guests can browse public company information and available slots without signing in. The guest directory uses your search to find matching companies."
      },
      {
        "title": "Information AIMS receives",
        "body": "Your coordinator imports your name, student number, email, program and term from the student roster. The roster may also include gender and a contact number. AIMS stores account and profile information, including any profile photo you provide. Staff and supervisor accounts use role and contact information to manage access and send invitations."
      },
      {
        "title": "Internship information and how it is used",
        "body": "AIMS uses applications, documents, signed school letters, company decisions, journals, approved hours, evaluations and completion records to administer and monitor placements. Documents may contain education, medical or other sensitive information. Upload only what the requirement calls for. AIMS can extract text to help identify or review documents. Staff review submissions when required."
      },
      {
        "title": "Attendance and absence information",
        "body": "Recording attendance may include a photo, location coordinates and capture time. AIMS uses the evidence you submit with an attendance event for review. It also records breaks, time corrections and absence requests. Include only the details needed to explain an absence."
      },
      {
        "title": "Who can see records",
        "body": "Access follows each role’s responsibilities and assigned students, programs or companies. Coordinators review assigned students. Department heads and the Dean can view records and letters within their oversight and signing duties. Linked supervisors see relevant applicants and interns, including files shared for those workflows. Group letters can include the student details needed for a joint endorsement. Career Center and administrators have access for their authorized work. Company evaluation scores and comments are visible to the relevant supervisor and coordinator in the completion workflow."
      },
      {
        "title": "Sessions, activity and service providers",
        "body": "AIMS uses browser and app storage for sessions and preferences. It records signed-in activity, including platform and timestamps, to help administer accounts and show usage statistics. Hosting and file storage support AIMS. EmailJS delivers account emails such as password-reset codes and invitations. When mobile push is enabled, Expo receives a device push token and notification content needed to deliver the alert."
      },
      {
        "title": "Record retention",
        "body": "Signing out or uninstalling the app leaves records stored on the server. Document history, application attachments and archived internship records may be kept for academic administration and lawful recordkeeping under applicable university policies. Contact the university for the retention rules that apply to your record."
      },
      {
        "title": "Privacy rights and contact",
        "body": "To ask about the use of your data or request access, correction, or deletion where applicable, contact the USTP Office of the Data Protection Officer at dpo@ustp.edu.ph. You may also lodge a complaint with the Philippine National Privacy Commission under the Data Privacy Act of 2012. Use your coordinator or the AIMS administrator for routine internship or account help."
      }
    ]
  }
} as const
