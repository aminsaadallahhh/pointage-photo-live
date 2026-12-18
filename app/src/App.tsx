import { lazy, Suspense } from "react";
import { NavLink, Navigate, Route, Routes } from "react-router-dom";
import { useAuth } from "./lib/auth";
import { personName } from "./lib/format";
import { ROLE_LABEL } from "./lib/labels";
import { Loading, ErrorBox } from "./components/ui";
import Login from "./pages/Login";
import Clock from "./pages/Clock";
import MyTime from "./pages/MyTime";
import MyRequests from "./pages/MyRequests";
const Today = lazy(() => import("./pages/Today"));
const Approvals = lazy(() => import("./pages/Approvals"));
const Reports = lazy(() => import("./pages/Reports"));
const EmployeeDetail = lazy(() => import("./pages/EmployeeDetail"));
const Employees = lazy(() => import("./pages/admin/Employees"));
const Sites = lazy(() => import("./pages/admin/Sites"));
const Rules = lazy(() => import("./pages/admin/Rules"));
const Calendar = lazy(() => import("./pages/admin/Calendar"));
const Periods = lazy(() => import("./pages/admin/Periods"));
const AuditLog = lazy(() => import("./pages/admin/AuditLog"));

export default function App() {
  const auth = useAuth();
  if (auth.loading) return <div className="wrap"><Loading /></div>;
  if (!auth.session) return <Login />;
  if (auth.error || !auth.profile) return <div className="wrap"><ErrorBox error={auth.error ?? "Profil introuvable."} /><button onClick={auth.signOut}>Déconnexion</button></div>;

  const topRole = (["super_admin", "admin", "hr_manager", "site_manager", "team_leader", "employee"] as const).find(r => auth.has(r)) ?? "employee";
  const adminArea = auth.isCompanyWide;
  const links: [string, string, boolean][] = [
    ["/aujourdhui", "Aujourd'hui", auth.isManager],
    ["/pointage", "Pointer", true],
    ["/mes-heures", "Mes heures", true],
    ["/mes-demandes", "Mes demandes", true],
    ["/validations", "Validations", auth.isManager],
    ["/rapports", "Rapports", auth.isManager],
    ["/admin/employes", "Employés", adminArea],
    ["/admin/sites", "Sites", auth.isAdmin],
    ["/admin/regles", "Règles", auth.isAdmin],
    ["/admin/calendrier", "Calendrier", adminArea],
    ["/admin/periodes", "Clôtures", adminArea],
    ["/admin/journal", "Journal", adminArea],
  ];
  return <>
    <header className="topbar">
      <div className="brand">Pointage</div>
      <nav aria-label="Navigation principale">
        {links.filter(l => l[2]).map(([to, label]) => <NavLink key={to} to={to}>{label}</NavLink>)}
      </nav>
      <div className="me">
        <span>{personName(auth.profile)}<small>{ROLE_LABEL[topRole]}</small></span>
        <button className="secondary" onClick={auth.signOut}>Déconnexion</button>
      </div>
    </header>
    <main className="wrap">
      <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/" element={<Navigate to={auth.isManager ? "/aujourdhui" : "/pointage"} replace />} />
        <Route path="/pointage" element={<Clock />} />
        <Route path="/mes-heures" element={<MyTime />} />
        <Route path="/mes-demandes" element={<MyRequests />} />
        {auth.isManager && <>
          <Route path="/aujourdhui" element={<Today />} />
          <Route path="/validations" element={<Approvals />} />
          <Route path="/rapports" element={<Reports />} />
          <Route path="/employes/:id" element={<EmployeeDetail />} />
        </>}
        {adminArea && <>
          <Route path="/admin/employes" element={<Employees />} />
          <Route path="/admin/calendrier" element={<Calendar />} />
          <Route path="/admin/periodes" element={<Periods />} />
          <Route path="/admin/journal" element={<AuditLog />} />
        </>}
        {auth.isAdmin && <>
          <Route path="/admin/sites" element={<Sites />} />
          <Route path="/admin/regles" element={<Rules />} />
        </>}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
    </main>
  </>;
}
