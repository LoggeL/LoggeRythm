import React, { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { openGoogleAuthSession } from '../auth/authBrowser';
import { useAuth } from '../auth/AuthContext';
import { isValidEmail, normalizeEmail } from '../auth/email';
import {
  beginGoogleSignInAttempt,
  clearPendingGoogleOAuth,
  consumePendingGoogleOAuth,
  endGoogleCallbackAttempt,
  googleOAuthErrorMessage,
  isGoogleCallbackHandled,
  markGoogleCallbackHandled,
  parseGoogleCallbackUrl,
  savePendingGoogleOAuth,
  tryBeginGoogleCallback,
  validateGoogleAuthUrl,
} from '../auth/googleOAuth';
import { presentError } from '../auth/presentationError';
import {
  createPasskeyCredential,
  defaultPasskeyName,
  getPasskeyCredential,
  isPasskeyCancellation,
  passkeyErrorMessage,
} from '../auth/passkeys';
import {
  buildPasskeySignupRequest,
  buildRegisterRequest,
  RegistrationValidationError,
} from '../auth/registration';
import { registrationLinkFromUrl } from '../auth/inviteLink';
import AppIcon from '../components/AppIcon';
import AuthBackdrop from '../components/AuthBackdrop';
import BrandLockup from '../components/BrandLockup';
import { FormField, PasswordField } from '../components/FormField';
import { GoogleAuthButton } from '../components/GoogleAuthButton';
import { GuestJamEntry } from '../components/party/GuestJamEntry';
import { PasskeyAuthButton } from '../components/PasskeyAuthButton';
import { ActionButton, AppText } from '../components/ui';
import {
  getCurrentApiBase,
  MAX_API_ORIGIN_LENGTH,
  normalizeSignInApiBase,
  PRODUCTION_API_BASE,
} from '../config';
import { strings } from '../localization';
import { colors, layout, metrics, opacity, radii, spacing } from '../theme';
import { useTvEnvironment } from '../tv';
import { authErrorField } from './authErrorField';

type AuthMode = 'sign-in' | 'create-account';

const formGutter = spacing.xl;
/** The form never grows wider than a phone column on tablets and in landscape. */
const FORM_MAX_WIDTH = layout.artwork.hero * 2;
/** Android TV: one centred column that is quick to read from the sofa. */
const TV_FORM_MAX_WIDTH = 440;

interface GoogleSignInCallbackContext {
  authRequestInFlightRef: { current: boolean };
  completeGoogleLogin: (code: string, handoffSecret: string, apiBase: string) => Promise<void>;
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
  isActive: () => boolean;
  /** True when the caller (`onStartGoogle`) already holds `authRequestInFlightRef` and `busy`. */
  fromAuthBrowser?: boolean;
}

async function completeGoogleSignInCallback(
  url: string,
  callback: NonNullable<ReturnType<typeof parseGoogleCallbackUrl>>,
  ctx: GoogleSignInCallbackContext,
): Promise<boolean> {
  const fromAuthBrowser = ctx.fromAuthBrowser === true;
  if (!fromAuthBrowser && ctx.authRequestInFlightRef.current) return false;
  if (!tryBeginGoogleCallback(url)) return false;

  try {
    let claim: Awaited<ReturnType<typeof consumePendingGoogleOAuth>>;
    try {
      claim = await consumePendingGoogleOAuth('signin');
    } catch (cause) {
      if (ctx.isActive()) ctx.setError(presentError(cause, strings.auth.googleSignInFailed).message);
      return false;
    }
    if (!ctx.isActive()) return false;
    // A profile link callback reaching the sign-in screen means the session
    // ended while the browser was open: the link cannot finish any more.
    if (claim.kind === 'other-purpose') {
      markGoogleCallbackHandled(url);
      try {
        await clearPendingGoogleOAuth();
      } catch (cause) {
        if (ctx.isActive()) ctx.setError(presentError(cause, strings.auth.googleLinkSignedOut).message);
        return false;
      }
      if (ctx.isActive()) ctx.setError(strings.auth.googleLinkSignedOut);
      return false;
    }
    if (claim.kind !== 'none') markGoogleCallbackHandled(url);
    if (claim.kind !== 'claimed') {
      ctx.setError(strings.auth.googleSessionExpired);
      return false;
    }
    const pending = claim.pending;
    if (callback.kind === 'error') {
      ctx.setError(googleOAuthErrorMessage(callback.error));
      return false;
    }
    let authenticationCommitted = false;
    if (!fromAuthBrowser) {
      ctx.authRequestInFlightRef.current = true;
      ctx.setBusy(true);
    }
    ctx.setError(null);
    try {
      await ctx.completeGoogleLogin(callback.code, pending.handoffSecret, pending.serverUrl);
      authenticationCommitted = true;
      AccessibilityInfo.announceForAccessibility(strings.auth.signedIn);
      return true;
    } catch (cause) {
      if (ctx.isActive()) {
        ctx.setError(presentError(cause, strings.auth.googleSignInFailed).message);
      }
      return false;
    } finally {
      if (!fromAuthBrowser) {
        if (!authenticationCommitted) ctx.authRequestInFlightRef.current = false;
        if (ctx.isActive()) ctx.setBusy(false);
      }
    }
  } finally {
    endGoogleCallbackAttempt(url);
  }
}

export default function LoginScreen() {
  const {
    login,
    register,
    startGoogleLogin,
    completeGoogleLogin,
    startPasskeyLogin,
    completePasskeyLogin,
    startPasskeySignup,
    completePasskeySignup,
  } = useAuth();
  const insets = useSafeAreaInsets();
  const tv = useTvEnvironment();
  const [mode, setMode] = useState<AuthMode>('sign-in');
  const [serverUrl, setServerUrl] = useState(getCurrentApiBase());
  const serverUrlRef = useRef(serverUrl);
  const authRequestInFlightRef = useRef(false);
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [invite, setInvite] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverSwitchNotice, setServerSwitchNotice] = useState<string | null>(null);
  const [passkeyBusy, setPasskeyBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const applyUrl = (url: string | null) => {
      if (!active || url === null) return;
      const googleCallback = parseGoogleCallbackUrl(url);
      if (googleCallback !== null) {
        void completeGoogleSignInCallback(url, googleCallback, {
          authRequestInFlightRef,
          completeGoogleLogin,
          setBusy,
          setError,
          isActive: () => active,
        });
        return;
      }
      const registrationLink = registrationLinkFromUrl(url);
      if (registrationLink === null) return;
      // Never repaint or clear the form for a link while an authentication
      // request is already bound to the currently visible origin. Otherwise a
      // production link could make an in-flight custom-server login appear to
      // have switched destinations even though its response will persist the
      // original custom origin. The link can be opened again after a failure.
      if (authRequestInFlightRef.current) return;
      // A production registration link must not silently send its invite or
      // credentials to a previously selected custom server. The originless app
      // scheme intentionally remains relative to the visible form selection.
      if (registrationLink.source === 'production-https') {
        let switchingServer = true;
        try {
          switchingServer =
            normalizeSignInApiBase(serverUrlRef.current) !== PRODUCTION_API_BASE;
        } catch {
          // An invalid draft is still a different destination and must not keep
          // credentials when a production link replaces it.
        }
        if (switchingServer) {
          setDisplayName('');
          setEmail('');
          setPassword('');
          setConfirmPassword('');
          setInvite('');
        }
        serverUrlRef.current = PRODUCTION_API_BASE;
        setServerUrl(PRODUCTION_API_BASE);
        if (switchingServer) {
          setServerSwitchNotice(strings.auth.productionLinkServerChanged);
          AccessibilityInfo.announceForAccessibility(
            strings.auth.productionLinkServerChanged,
          );
        }
      }
      if (registrationLink.invite !== null) setInvite(registrationLink.invite);
      setMode('create-account');
      setError(null);
    };
    void Linking.getInitialURL().then((url) => {
      // Android returns the launch link for the whole process; a Google
      // callback an earlier mount (or the link flow) took is not news.
      if (url !== null && isGoogleCallbackHandled(url)) return;
      applyUrl(url);
    }).catch((cause) => {
      if (active) setError(presentError(cause, strings.auth.inviteLinkFailed).message);
    });
    const subscription = Linking.addEventListener('url', ({ url }) => applyUrl(url));
    return () => {
      active = false;
      subscription.remove();
    };
  }, [completeGoogleLogin]);

  const onSubmit = async () => {
    if (authRequestInFlightRef.current) return;
    setError(null);
    let normalizedServer: string;
    try {
      normalizedServer = normalizeSignInApiBase(serverUrlRef.current);
    } catch {
      setError(strings.auth.serverInvalid);
      return;
    }
    serverUrlRef.current = normalizedServer;
    setServerUrl(normalizedServer);
    let action: () => Promise<void>;
    if (mode === 'sign-in') {
      const normalizedEmail = normalizeEmail(email);
      if (!normalizedEmail || !password) {
        setError(strings.auth.credentialsRequired);
        return;
      }
      if (!isValidEmail(normalizedEmail)) {
        setError(strings.auth.emailInvalid);
        return;
      }
      action = () => login(normalizedEmail, password, normalizedServer);
    } else {
      try {
        const request = buildRegisterRequest({
          displayName,
          email,
          password,
          confirmPassword,
          invite,
        });
        action = () => register(request, normalizedServer);
      } catch (cause) {
        setError(
          cause instanceof RegistrationValidationError
            ? cause.message
            : strings.auth.createAccountFailed,
        );
        return;
      }
    }

    let authenticationCommitted = false;
    authRequestInFlightRef.current = true;
    setBusy(true);
    try {
      await action();
      authenticationCommitted = true;
      AccessibilityInfo.announceForAccessibility(
        creatingAccount ? strings.auth.accountCreated : strings.auth.signedIn,
      );
    } catch (cause) {
      setError(
        presentError(
          cause,
          mode === 'create-account' ? strings.auth.createAccountFailed : strings.auth.signInFailed,
        ).message,
      );
    } finally {
      if (!authenticationCommitted) authRequestInFlightRef.current = false;
      setBusy(false);
    }
  };

  const changeMode = () => {
    setMode((current) => (current === 'sign-in' ? 'create-account' : 'sign-in'));
    setError(null);
    setServerSwitchNotice(null);
  };

  const changeServerUrl = (value: string) => {
    serverUrlRef.current = value;
    setServerUrl(value);
    setServerSwitchNotice(null);
  };

  const onStartGoogle = async () => {
    if (authRequestInFlightRef.current) return;
    setError(null);
    let normalizedServer: string;
    try {
      normalizedServer = normalizeSignInApiBase(serverUrlRef.current);
    } catch {
      setError(strings.auth.serverInvalid);
      return;
    }
    serverUrlRef.current = normalizedServer;
    setServerUrl(normalizedServer);
    let authenticationCommitted = false;
    authRequestInFlightRef.current = true;
    setBusy(true);
    try {
      const started = await startGoogleLogin(
        creatingAccount ? (invite.trim() || null) : null,
        normalizedServer,
      );
      const validatedAuthUrl = validateGoogleAuthUrl(started.auth_url);
      await savePendingGoogleOAuth({
        version: 2,
        purpose: 'signin',
        serverUrl: normalizedServer,
        handoffSecret: started.handoff_secret,
        expiresAt: Date.now() + started.expires_in_sec * 1000,
      });
      beginGoogleSignInAttempt();
      const outcome = await openGoogleAuthSession(validatedAuthUrl);
      if (outcome.type === 'cancel') {
        await clearPendingGoogleOAuth().catch((cleanupCause) => {
          console.error('[LoggeRythm] could not clear pending Google sign-in state', cleanupCause);
        });
        setError(strings.auth.googleSignInCancelled);
        return;
      }
      if (outcome.type === 'success') {
        const parsedCallback = parseGoogleCallbackUrl(outcome.url);
        if (parsedCallback === null) {
          await clearPendingGoogleOAuth().catch((cleanupCause) => {
            console.error('[LoggeRythm] could not clear pending Google sign-in state', cleanupCause);
          });
          console.error('[LoggeRythm] Auth browser returned an unexpected Google sign-in callback URI');
          setError(strings.auth.googleSignInFailed);
          return;
        }
        authenticationCommitted = await completeGoogleSignInCallback(
          outcome.url,
          parsedCallback,
          {
            authRequestInFlightRef,
            completeGoogleLogin,
            setBusy,
            setError,
            isActive: () => true,
            fromAuthBrowser: true,
          },
        );
      }
    } catch (cause) {
      await clearPendingGoogleOAuth().catch((cleanupCause) => {
        console.error('[LoggeRythm] could not clear pending Google sign-in state', cleanupCause);
      });
      setError(presentError(cause, strings.auth.googleSignInFailed).message);
    } finally {
      if (!authenticationCommitted) authRequestInFlightRef.current = false;
      setBusy(false);
    }
  };

  const onPasskey = async () => {
    if (authRequestInFlightRef.current) return;
    setError(null);
    let normalizedServer: string;
    try {
      normalizedServer = normalizeSignInApiBase(serverUrlRef.current);
    } catch {
      setError(strings.auth.serverInvalid);
      return;
    }
    serverUrlRef.current = normalizedServer;
    setServerUrl(normalizedServer);
    let ceremony: () => Promise<void>;
    if (creatingAccount) {
      let request: ReturnType<typeof buildPasskeySignupRequest>;
      try {
        request = buildPasskeySignupRequest({ displayName, email, invite });
      } catch (cause) {
        setError(
          cause instanceof RegistrationValidationError
            ? cause.message
            : strings.auth.passkeyCreateAccountFailed,
        );
        return;
      }
      ceremony = async () => {
        const started = await startPasskeySignup(request, normalizedServer);
        const credential = await createPasskeyCredential(started.options);
        await completePasskeySignup(
          started.challenge_id,
          credential,
          defaultPasskeyName(),
          normalizedServer,
        );
      };
    } else {
      ceremony = async () => {
        const started = await startPasskeyLogin(normalizedServer);
        const credential = await getPasskeyCredential(started.options);
        await completePasskeyLogin(started.challenge_id, credential, normalizedServer);
      };
    }

    let authenticationCommitted = false;
    authRequestInFlightRef.current = true;
    setBusy(true);
    setPasskeyBusy(true);
    try {
      await ceremony();
      authenticationCommitted = true;
      AccessibilityInfo.announceForAccessibility(
        creatingAccount ? strings.auth.accountCreated : strings.auth.signedIn,
      );
    } catch (cause) {
      setError(
        isPasskeyCancellation(cause)
          ? strings.auth.passkeyCancelled
          : passkeyErrorMessage(
            cause,
            creatingAccount ? strings.auth.passkeyCreateAccountFailed : strings.auth.passkeySignInFailed,
            { signingIn: !creatingAccount },
          ),
      );
    } finally {
      if (!authenticationCommitted) authRequestInFlightRef.current = false;
      setBusy(false);
      setPasskeyBusy(false);
    }
  };

  const requiredMissing =
    !serverUrl.trim() ||
    !email.trim() ||
    !password ||
    (mode === 'create-account' && (!displayName.trim() || !confirmPassword));
  const creatingAccount = mode === 'create-account';
  const submitLabel = creatingAccount ? strings.auth.createAccount : strings.auth.signIn;
  const busyLabel = passkeyBusy
    ? (creatingAccount ? strings.auth.creatingAccountWithPasskey : strings.auth.signingInWithPasskey)
    : (creatingAccount ? strings.auth.creatingAccount : strings.auth.signingIn);

  // A local validation message belongs under its input; anything else
  // (server responses, link failures) stays in the form-level alert.
  const errorField = authErrorField(error);
  const fieldError = (field: NonNullable<typeof errorField>) =>
    errorField === field ? error : null;

  // The TV keeps the server field below the fold, so its error shows by the button.
  const serverError = tv.isTv ? null : fieldError('server');
  const formError = errorField === null || (tv.isTv && errorField === 'server') ? error : null;
  const tvFocusRing = tv.isTv ? true : undefined;

  const serverFields = (
    <>
      <FormField
        testID="login-server"
        label={strings.auth.server}
        accessibilityLabel={strings.auth.server}
        placeholder={strings.auth.serverPlaceholder}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        value={serverUrl}
        onChangeText={changeServerUrl}
        maxLength={MAX_API_ORIGIN_LENGTH + 1}
        returnKeyType="next"
        editable={!busy}
        error={serverError}
        tvFocusRing={tvFocusRing}
      />
      <AppText testID="login-server-hint" variant="caption" color="secondary">
        {strings.auth.serverCredentialNotice}
      </AppText>
    </>
  );
  const switchNotice = serverSwitchNotice ? (
    <AppText testID="login-server-switch-notice" variant="callout" color="warning">
      {serverSwitchNotice}
    </AppText>
  ) : null;

  const credentialFields = (
    <>
      {creatingAccount ? (
        <FormField
          testID="register-display-name"
          label={strings.auth.displayName}
          accessibilityLabel={strings.auth.displayName}
          value={displayName}
          onChangeText={setDisplayName}
          autoComplete="name"
          maxLength={120}
          returnKeyType="next"
          editable={!busy}
          error={fieldError('displayName')}
          autoFocus={tv.isTv ? true : undefined}
          tvFocusRing={tvFocusRing}
        />
      ) : null}
      <FormField
        testID="login-email"
        label={strings.auth.email}
        accessibilityLabel={strings.auth.email}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        value={email}
        onChangeText={setEmail}
        autoComplete="email"
        returnKeyType="next"
        editable={!busy}
        error={fieldError('email')}
        autoFocus={tv.isTv && !creatingAccount ? true : undefined}
        tvFocusRing={tvFocusRing}
      />
      <PasswordField
        testID="login-password"
        label={strings.auth.password}
        accessibilityLabel={strings.auth.password}
        value={password}
        onChangeText={setPassword}
        autoComplete={creatingAccount ? 'new-password' : 'current-password'}
        returnKeyType={creatingAccount ? 'next' : 'done'}
        onSubmitEditing={creatingAccount ? undefined : () => void onSubmit()}
        editable={!busy}
        error={fieldError('password')}
        tvFocusRing={tvFocusRing}
      />
      {creatingAccount ? (
        <>
          <PasswordField
            testID="register-confirm-password"
            label={strings.auth.confirmPassword}
            accessibilityLabel={strings.auth.confirmPassword}
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            autoComplete="new-password"
            returnKeyType="next"
            editable={!busy}
            error={fieldError('confirmPassword')}
            tvFocusRing={tvFocusRing}
          />
          <FormField
            testID="register-invite"
            label={strings.auth.inviteOptional}
            accessibilityLabel={strings.auth.inviteOptional}
            autoCapitalize="none"
            autoCorrect={false}
            value={invite}
            onChangeText={setInvite}
            returnKeyType="done"
            onSubmitEditing={() => void onSubmit()}
            editable={!busy}
            tvFocusRing={tvFocusRing}
          />
        </>
      ) : null}
    </>
  );

  const errorAlert = formError !== null ? (
    <View
      testID="auth-error"
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      style={styles.error}
    >
      <AppIcon name="alert-circle-outline" color={colors.danger} size={20} />
      <AppText variant="callout" color="danger" style={styles.errorText}>{formError}</AppText>
    </View>
  ) : null;

  const submitActions = (
    <>
      {busy ? (
        <View
          testID="auth-submit-progress"
          accessibilityRole="progressbar"
          accessibilityLabel={busyLabel}
          accessibilityLiveRegion="polite"
        >
          <AppText variant="callout" color="secondary" align="center">{busyLabel}</AppText>
        </View>
      ) : null}
      <ActionButton
        testID={creatingAccount ? 'register-submit' : 'login-submit'}
        label={submitLabel}
        accessibilityLabel={busy ? busyLabel : submitLabel}
        busy={busy}
        disabled={requiredMissing}
        fullWidth
        onPress={onSubmit}
      />
      <PasskeyAuthButton
        serverUrl={serverUrl}
        creatingAccount={creatingAccount}
        disabled={busy}
        onPress={() => void onPasskey()}
      />
      <GoogleAuthButton
        serverUrl={serverUrl}
        creatingAccount={creatingAccount}
        disabled={busy}
        busy={false}
        onPress={() => void onStartGoogle()}
      />
    </>
  );

  const modeToggle = (
    <Pressable
      testID="auth-mode-toggle"
      accessibilityLabel={creatingAccount ? strings.auth.signInInstead : strings.auth.createAccountInstead}
      accessibilityRole="button"
      accessibilityState={{ disabled: busy }}
      style={({ pressed }) => [
        styles.modeToggle,
        pressed ? styles.pressed : null,
        busy ? styles.disabled : null,
      ]}
      onPress={changeMode}
      disabled={busy}
    >
      <AppText variant="label" color="accent" align="center">
        {creatingAccount ? strings.auth.existingAccountPrompt : strings.auth.newAccountPrompt}
      </AppText>
    </Pressable>
  );

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <AuthBackdrop />
      <ScrollView
        testID="auth-scroll"
        contentContainerStyle={[
          styles.scrollContent,
          tv.isTv
            ? {
                paddingTop: tv.overscan.top,
                paddingRight: tv.overscan.right,
                paddingBottom: tv.overscan.bottom,
                paddingLeft: tv.overscan.left,
              }
            : {
                paddingTop: formGutter + insets.top,
                paddingRight: formGutter + insets.right,
                paddingBottom: formGutter + insets.bottom,
                paddingLeft: formGutter + insets.left,
              },
        ]}
        contentInsetAdjustmentBehavior="never"
        scrollIndicatorInsets={insets}
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        keyboardShouldPersistTaps="handled"
      >
        {tv.isTv ? (
          // Sign-in first. Creating an account and joining a Jam need long typing
          // and are left to the phone; an invite link still opens registration.
          <View testID="auth-card" style={styles.tvCard}>
            <View style={styles.tvHeader}>
              <BrandLockup compact horizontal accessible={false} />
              <AppText variant="title" accessibilityRole="header">{submitLabel}</AppText>
            </View>
            {switchNotice}
            {credentialFields}
            {errorAlert}
            {submitActions}
            {creatingAccount ? modeToggle : null}
            {serverFields}
          </View>
        ) : (
          <View testID="auth-card" style={styles.card}>
            <BrandLockup style={styles.logo} />
            <AppText variant="title" align="center" accessibilityRole="header">{submitLabel}</AppText>

            <View style={styles.fields}>
              {serverFields}
              {switchNotice}
              {credentialFields}
            </View>

            {errorAlert}

            <View style={styles.actions}>
              {submitActions}
              {modeToggle}
              <GuestJamEntry serverUrl={serverUrl} disabled={busy} />
            </View>
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  scrollContent: { flexGrow: 1, justifyContent: 'center', alignItems: 'center' },
  card: { gap: spacing.xl, width: '100%', maxWidth: FORM_MAX_WIDTH },
  logo: { alignSelf: 'center' },
  tvCard: { gap: spacing.sm, width: '100%', maxWidth: TV_FORM_MAX_WIDTH },
  tvHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  fields: { gap: layout.stackGap },
  error: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.dangerSubtle,
  },
  errorText: { flex: 1 },
  actions: { gap: spacing.xs },
  modeToggle: {
    minHeight: metrics.minimumTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  pressed: { opacity: opacity.pressed },
  disabled: { opacity: opacity.disabled },
});
