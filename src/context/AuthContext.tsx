import { auth } from "@/src/firebase";
import { makeRedirectUri } from "expo-auth-session";
import * as Google from "expo-auth-session/providers/google";
import type { FirebaseRecaptchaVerifierModal } from "expo-firebase-recaptcha";
import * as WebBrowser from "expo-web-browser";
import {
  GoogleAuthProvider,
  getRedirectResult,
  onAuthStateChanged,
  PhoneAuthProvider,
  RecaptchaVerifier,
  signInWithCredential,
  signInWithPhoneNumber,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  browserPopupRedirectResolver,
  type ConfirmationResult,
  type User as FirebaseUser,
} from "firebase/auth";
import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Platform } from "react-native";

WebBrowser.maybeCompleteAuthSession();

type User = {
  uid: string;
  name: string;
  email: string;
  avatar: string;
};

interface AuthContextType {
  user: User | null;
  loginWithGoogle: () => Promise<void>;
  sendOtp: (
    phoneNumber: string,
    verifier?: FirebaseRecaptchaVerifierModal | null,
  ) => Promise<void>;
  verifyOtp: (code: string) => Promise<void>;
  setRecaptchaVerifier: (ref: FirebaseRecaptchaVerifierModal | null) => void;
  verificationId: string | null;
  logout: () => void;
  isLoading: boolean;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loginWithGoogle: async () => {},
  sendOtp: async () => {},
  verifyOtp: async () => {},
  setRecaptchaVerifier: () => {},
  verificationId: null,
  logout: () => {},
  isLoading: true,
});

export const useAuth = () => useContext(AuthContext);

function mapFirebaseUser(fbUser: FirebaseUser): User {
  return {
    uid: fbUser.uid,
    name: fbUser.displayName || "Student",
    email: fbUser.email || fbUser.phoneNumber || "",
    avatar:
      fbUser.photoURL ||
      "https://ui-avatars.com/api/?name=" +
        encodeURIComponent(fbUser.displayName || "Student") +
        "&background=random",
  };
}

function toE164Phone(raw: string): string {
  const trimmed = raw.trim().replace(/[\s-]/g, "");
  if (trimmed.startsWith("+")) {
    return `+${trimmed.slice(1).replace(/\D/g, "")}`;
  }
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 10) {
    return `+91${digits}`;
  }
  return `+${digits}`;
}

function useFirebaseSession() {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [recaptchaVerifier, setRecaptchaVerifier] =
    useState<FirebaseRecaptchaVerifierModal | null>(null);
  const [verificationId, setVerificationId] = useState<string | null>(null);
  const confirmationRef = React.useRef<ConfirmationResult | null>(null);
  const webRecaptchaRef = React.useRef<RecaptchaVerifier | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser: FirebaseUser | null) => {
      setUser(fbUser ? mapFirebaseUser(fbUser) : null);
      setIsLoading(false);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    void getRedirectResult(auth, browserPopupRedirectResolver).catch(() => {});
  }, []);

  const clearWebRecaptcha = () => {
    if (Platform.OS !== "web") return;
    try {
      webRecaptchaRef.current?.clear();
    } catch {
      // ignore
    }
    webRecaptchaRef.current = null;
    if (typeof document !== "undefined") {
      const el = document.getElementById("recaptcha-container");
      if (el) el.innerHTML = "";
    }
  };

  const getWebRecaptcha = async () => {
    if (typeof document === "undefined") {
      throw new Error("Phone login is only available in the browser.");
    }
    const container = document.getElementById("recaptcha-container");
    if (!container) {
      throw new Error("reCAPTCHA is not ready. Refresh the page and try again.");
    }
    clearWebRecaptcha();
    const verifier = new RecaptchaVerifier(auth, "recaptcha-container", {
      size: "invisible",
      callback: () => {},
      "expired-callback": () => {
        clearWebRecaptcha();
      },
    });
    webRecaptchaRef.current = verifier;
    await verifier.render();
    return verifier;
  };

  const sendOtp = async (
    phoneNumber: string,
    verifier?: FirebaseRecaptchaVerifierModal | null,
  ) => {
    const formatted = toE164Phone(phoneNumber);
    if (!/^\+[1-9]\d{7,14}$/.test(formatted)) {
      throw new Error("Enter a valid mobile number with country code, e.g. +91XXXXXXXXXX");
    }

    setIsLoading(true);
    try {
      if (Platform.OS === "web") {
        const appVerifier = await getWebRecaptcha();
        const confirmation = await signInWithPhoneNumber(
          auth,
          formatted,
          appVerifier,
        );
        confirmationRef.current = confirmation;
        setVerificationId(confirmation.verificationId);
        return;
      }

      const activeVerifier = verifier ?? recaptchaVerifier;
      if (!activeVerifier) {
        throw new Error("Recaptcha verifier not ready");
      }
      const confirmation = await signInWithPhoneNumber(
        auth,
        formatted,
        activeVerifier as any,
      );
      confirmationRef.current = confirmation;
      setVerificationId(confirmation.verificationId);
    } catch (error) {
      if (Platform.OS === "web") {
        clearWebRecaptcha();
      }
      throw error;
    } finally {
      setIsLoading(false);
    }
  };

  const verifyOtp = async (code: string) => {
    const trimmed = code.trim();
    if (!trimmed) {
      throw new Error("Enter the 6-digit code from SMS");
    }
    setIsLoading(true);
    try {
      if (confirmationRef.current) {
        await confirmationRef.current.confirm(trimmed);
      } else if (verificationId) {
        const credential = PhoneAuthProvider.credential(verificationId, trimmed);
        await signInWithCredential(auth, credential);
      } else {
        throw new Error("Request an OTP first");
      }
      confirmationRef.current = null;
      setVerificationId(null);
      clearWebRecaptcha();
    } finally {
      setIsLoading(false);
    }
  };

  const logout = () => {
    void signOut(auth);
  };

  return {
    user,
    isLoading,
    setIsLoading,
    recaptchaVerifier,
    setRecaptchaVerifier,
    verificationId,
    sendOtp,
    verifyOtp,
    logout,
  };
}

function googleProvider() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return provider;
}

const WebAuthProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const session = useFirebaseSession();

  const loginWithGoogle = async () => {
    session.setIsLoading(true);
    try {
      await signInWithPopup(
        auth,
        googleProvider(),
        browserPopupRedirectResolver,
      );
    } catch (error: any) {
      const code = String(error?.code || "");
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        return;
      }
      if (code === "auth/popup-blocked") {
        await signInWithRedirect(
          auth,
          googleProvider(),
          browserPopupRedirectResolver,
        );
        return;
      }
      throw error;
    } finally {
      if (auth.currentUser) {
        session.setIsLoading(false);
      } else {
        session.setIsLoading(false);
      }
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user: session.user,
        loginWithGoogle,
        sendOtp: session.sendOtp,
        verifyOtp: session.verifyOtp,
        setRecaptchaVerifier: session.setRecaptchaVerifier,
        verificationId: session.verificationId,
        logout: session.logout,
        isLoading: session.isLoading,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

const NativeAuthProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const session = useFirebaseSession();
  const handledGoogleToken = React.useRef<string | null>(null);

  const googleClientIds = useMemo(
    () => ({
      webClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
      androidClientId: process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID,
    }),
    [],
  );

  const redirectUri = useMemo(
    () => makeRedirectUri({ path: "auth", scheme: "onlineclasses" }),
    [],
  );

  const [request, response, promptAsync] = Google.useIdTokenAuthRequest({
    clientId: googleClientIds.webClientId,
    androidClientId: googleClientIds.androidClientId,
    redirectUri,
  });

  const {
    user,
    isLoading,
    setIsLoading,
    setRecaptchaVerifier,
    verificationId,
    sendOtp,
    verifyOtp,
    logout,
  } = session;

  useEffect(() => {
    const idToken =
      response?.type === "success" ? response.params?.id_token : undefined;
    if (!idToken || handledGoogleToken.current === idToken) return;
    handledGoogleToken.current = idToken;

    const run = async () => {
      setIsLoading(true);
      try {
        await signInWithCredential(
          auth,
          GoogleAuthProvider.credential(idToken),
        );
      } catch {
        handledGoogleToken.current = null;
        setIsLoading(false);
      }
    };

    void run();
  }, [response, setIsLoading]);

  const loginWithGoogle = async () => {
    if (!googleClientIds.webClientId && !googleClientIds.androidClientId) {
      throw new Error("Missing Google client IDs in env");
    }
    if (!request) {
      throw new Error("Google sign-in is not ready. Refresh the page and try again.");
    }

    setIsLoading(true);
    const result = await promptAsync();
    if (!result || result.type === "cancel" || result.type === "dismiss") {
      setIsLoading(false);
      return;
    }
    if (result.type === "error") {
      setIsLoading(false);
      throw new Error(result.error?.message || "Google sign-in failed");
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loginWithGoogle,
        sendOtp,
        verifyOtp,
        setRecaptchaVerifier,
        verificationId,
        logout,
        isLoading,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  if (Platform.OS === "web") {
    return <WebAuthProvider>{children}</WebAuthProvider>;
  }
  return <NativeAuthProvider>{children}</NativeAuthProvider>;
};
