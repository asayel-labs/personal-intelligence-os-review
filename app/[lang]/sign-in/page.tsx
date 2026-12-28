import { AuthPanel } from "@/components/auth/AuthForm";
import { BrainMark } from "@/components/world/BrainMark";
import { getDictionary } from "@/lib/i18n/get-dictionary";

export async function generateMetadata() {
  return { title: (await getDictionary()).auth.eyebrow };
}

export default async function SignInPage() {
  const t = await getDictionary();
  const a = t.auth;
  return (
    <div className="page container auth-page">
      <BrainMark className="auth-mark" />
      <AuthPanel
        header={{ eyebrow: a.eyebrow, eyebrowSignUp: a.eyebrowSignUp, title: a.title, lede: a.lede }}
        labels={{
          email: a.email,
          password: a.password,
          passwordHint: a.passwordHint,
          signIn: a.signIn,
          signUp: a.signUp,
          switchToSignUp: a.switchToSignUp,
          switchToSignIn: a.switchToSignIn,
          pending: a.pending,
          checkEmail: a.checkEmail,
          accountDeleted: a.accountDeleted,
          errors: a.errors,
        }}
      />
    </div>
  );
}
