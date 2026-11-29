
"""
AIMS SQLAlchemy Models

Import all database models here so SQLAlchemy can register
them with Base.metadata.

Includes:
- Core models
- Notification models
- Coordinator models
- Dean coordinator designation
- Document review
- Student onboarding verification
"""

# ============================================================
# CORE MODELS
# ============================================================

from app.models.user import User
from app.models.internship_completion import InternshipCompletionCase, InternshipCompletionEvent
from app.models.internship_deployment import InternshipDeployment
from app.models.company import Company
from app.models.hte_supervisor_company import HTESupervisorCompany
from app.models.application import Application
from app.models.document import Document
from app.models.document_deadline import DocumentDeadline, DocumentDeadlineReceipt
from app.models.company_request import CompanyRequest
from app.models.faculty_signing import AcademicSigners, FacultyLetter
from app.models.dtr import DTR
from app.models.journal import Journal

# ============================================================
# NOTIFICATION MODELS
# ============================================================

from app.models.notification import Notification
from app.models.notification_settings import NotificationSettings
from app.models.notification_campaign import NotificationCampaign

# ============================================================
# COORDINATOR MODELS
# ============================================================

from app.models.coordinator_assignment import CoordinatorStudentAssignment
from app.models.coordinator_evaluation import CoordinatorEvaluation

# ============================================================
# DEAN MODELS
# ============================================================

from app.models.dean_coordinator_designation import (
    DeanCoordinatorDesignation,
)

# ============================================================
# DOCUMENT REVIEW MODELS
# ============================================================

from app.models.document_review import DocumentReview

# ============================================================
# STUDENT ONBOARDING VERIFICATION MODELS
# ============================================================

from app.models.student_onboarding import (
    StudentOnboarding,
    StudentOnboardingSubmission,
)

from app.models.push import PushDevice, PushDelivery

from app.models.document_template import DocumentTemplateSeries, DocumentTemplateRevision

from app.models.direct_placement import DirectPlacement, DirectPlacementEvent

from app.models.notification_delivery import NotificationDeliveryPreference, NotificationEmailDelivery

from app.models.password_reset import PasswordResetChallenge, PasswordResetLimit, PasswordResetRevocation

from app.models.auth_session import AuthSession, AuthSessionCutoff

from app.models.academic_requirement import AcademicRequirement, AcademicRequirementEvent

from app.models.moa_file import MoaFile

from app.models.dtr_correction import DTRCorrection

from app.models.login_limit import LoginAttemptLimit

from app.models.submission_receipt import SubmissionReceipt
from app.models.internship_reminder import AttendanceAbsenceRequest, AttendanceReminderSchedule, AttendanceScheduleException, CompanyAttendanceHoliday, InternshipReminderReceipt

from app.models.user_usage import UserUsageActivity

from app.models.company_intake import CompanyIntake, CompanyIntakeEvent
from app.models.company_supervisor_invitation import CompanySupervisorInvitation, CompanySupervisorAccessEvent
