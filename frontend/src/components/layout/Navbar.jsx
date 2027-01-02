import React, { useEffect, useState } from "react";
import { Link, useNavigate, useLocation } from "react-router-dom";
import { useAuth } from "../../hooks/useAuth";
import ProfileDropdown from "../features/ProfileDropdown";
import { motion, AnimatePresence } from "framer-motion";
import {
  Zap, Menu, X, Sparkles, LayoutDashboard, User, ChevronDown, Bell
} from "lucide-react";
import api from "../../services/api";
import { getSocket } from "../../services/socket";
import { subscribeNotificationRefetch } from "../../utils/notificationSync";

const Navbar = ({ onScrollToSection }) => {
  const { isAuthenticated, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    if (!isAuthenticated) {
      setUnreadCount(0);
      return;
    }
    const refresh = async () => {
      try {
        const response = await api.get("/notifications", { params: { page: 1, limit: 1 } });
        setUnreadCount(response.data?.unreadCount || 0);
      } catch {
        setUnreadCount(0);
      }
    };
    refresh();
    const socket = getSocket();
    return subscribeNotificationRefetch(socket, refresh);
  }, [isAuthenticated]);

  const handleNavClick = (sectionId) => {
    setIsMobileMenuOpen(false);
    if (location.pathname !== "/") {
      navigate(`/#${sectionId}`);
    } else if (onScrollToSection) {
      onScrollToSection(sectionId);
    } else {
      const el = document.getElementById(sectionId);
      if (el) el.scrollIntoView({ behavior: "smooth" });
    }
  };

  const goToDashboard = () => {
    setIsMobileMenuOpen(false);
    if (user?.role === "organizer" || user?.role === "admin") {
      navigate("/organizer");
    } else {
      navigate("/participant");
    }
  };

  return (
    <header className="fixed top-0 w-full z-40 border-b border-white/5 bg-background/80 backdrop-blur-xl transition-all">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between relative">
        
        {/* Brand Logo */}
        <Link to="/" className="flex items-center gap-2.5 group">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-secondary shadow-lg shadow-primary/20 group-hover:scale-105 transition-transform duration-300">
            <Zap className="h-5 w-5 text-white fill-white" />
          </div>
          <span className="font-heading font-extrabold text-xl tracking-tight text-text-primary">
            Event<span className="text-primary">Buddy</span>
            <span className="text-[9px] uppercase font-bold text-text-secondary ml-2 border border-white/10 px-1.5 py-0.5 rounded-md bg-white/[0.03]">
              OS v3.0
            </span>
          </span>
        </Link>

        {/* Desktop Navigation Links */}
        <nav className="hidden md:flex items-center gap-7 text-sm font-sans font-medium text-text-secondary">
          <Link to="/" className="relative group hover:text-white transition-colors">
            Home
            <span className="absolute -bottom-1 left-0 w-0 h-0.5 bg-primary transition-all duration-300 group-hover:w-full rounded-full"></span>
          </Link>
          <Link to="/events" className="relative group hover:text-white transition-colors">
            Browse Events
            <span className="absolute -bottom-1 left-0 w-0 h-0.5 bg-primary transition-all duration-300 group-hover:w-full rounded-full"></span>
          </Link>
          <button onClick={() => handleNavClick("events")} className="relative group hover:text-white transition-colors">
            Events
            <span className="absolute -bottom-1 left-0 w-0 h-0.5 bg-primary transition-all duration-300 group-hover:w-full rounded-full"></span>
          </button>
          <button onClick={() => handleNavClick("ai-generator")} className="relative group hover:text-white transition-colors flex items-center gap-1.5 text-primary font-bold">
            <Sparkles className="h-3.5 w-3.5" />
            <span>AI Idea Engine</span>
            <span className="absolute -bottom-1 left-0 w-0 h-0.5 bg-primary transition-all duration-300 group-hover:w-full rounded-full"></span>
          </button>
          <button onClick={() => handleNavClick("about")} className="relative group hover:text-white transition-colors">
            About
            <span className="absolute -bottom-1 left-0 w-0 h-0.5 bg-primary transition-all duration-300 group-hover:w-full rounded-full"></span>
          </button>
        </nav>

        {/* Actions Section */}
        <div className="flex items-center gap-3">
          {isAuthenticated ? (
            <div className="relative flex items-center gap-3">
              <Link
                to="/notifications"
                aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ""}`}
                className="relative p-2 rounded-xl border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] text-slate-300"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-primary px-1 text-[9px] font-bold text-white">
                    {unreadCount > 99 ? "99+" : unreadCount}
                  </span>
                )}
              </Link>
              {/* Go to Dashboard Button */}
              <button
                onClick={goToDashboard}
                className="hidden sm:inline-flex items-center gap-1.5 px-4 py-2 bg-gradient-to-r from-primary to-primary-hover rounded-xl text-xs uppercase tracking-wider font-bold shadow-lg shadow-primary/20 hover:opacity-95 transition-all text-white font-sans"
              >
                <LayoutDashboard className="h-3.5 w-3.5" />
                <span>Dashboard</span>
              </button>

              {/* Profile Avatar Button */}
              <button
                onClick={() => setIsProfileOpen(!isProfileOpen)}
                className="flex items-center gap-2 p-1 pl-1.5 pr-2.5 rounded-full border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] hover:border-primary/40 transition-all focus:outline-none focus:ring-2 focus:ring-primary/50"
              >
                {user?.avatar ? (
                  <img
                    src={user.avatar}
                    alt={user.name}
                    className="h-7 w-7 rounded-full object-cover ring-2 ring-secondary/40"
                  />
                ) : (
                  <div className="h-7 w-7 rounded-full bg-gradient-to-br from-primary to-secondary flex items-center justify-center text-white text-xs font-extrabold shadow-sm">
                    {user?.name?.charAt(0).toUpperCase() || "U"}
                  </div>
                )}
                <span className="hidden lg:inline text-xs font-bold text-text-primary truncate max-w-[100px] font-sans">
                  {user?.name?.split(" ")[0]}
                </span>
                <ChevronDown className={`h-3.5 w-3.5 text-text-secondary transition-transform duration-300 ${isProfileOpen ? "rotate-180" : ""}`} />
              </button>

              {/* Profile Dropdown Component */}
              <ProfileDropdown
                isOpen={isProfileOpen}
                onClose={() => setIsProfileOpen(false)}
              />
            </div>
          ) : (
            <div className="flex items-center gap-2.5">
              <Link
                to="/login"
                className="btn-ghost text-xs uppercase tracking-wider font-bold py-2 px-4"
              >
                Login
              </Link>
              <Link
                to="/register"
                className="btn-primary text-xs uppercase tracking-wider font-bold py-2 px-4 hidden sm:block"
              >
                Sign Up
              </Link>
            </div>
          )}

          {/* Mobile Menu Toggle */}
          <button
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            className="md:hidden p-2 text-text-secondary hover:text-white rounded-xl bg-white/[0.03] border border-white/10 transition-colors"
          >
            {isMobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Navigation Drawer */}
      <AnimatePresence>
        {isMobileMenuOpen && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.3, ease: [0.25, 0.46, 0.45, 0.94] }}
            className="md:hidden border-t border-white/5 bg-background/95 backdrop-blur-2xl px-5 py-6 space-y-5 overflow-hidden origin-top"
          >
            <motion.nav 
              initial="hidden"
              animate="show"
              variants={{
                hidden: {},
                show: {
                  transition: { staggerChildren: 0.05 }
                }
              }}
              className="flex flex-col gap-3 font-sans font-medium text-sm text-text-secondary"
            >
              <motion.div variants={{ hidden: { opacity: 0, x: -10 }, show: { opacity: 1, x: 0 }}}>
                <Link to="/" onClick={() => setIsMobileMenuOpen(false)} className="block hover:text-white py-2 border-b border-white/5">Home</Link>
              </motion.div>
              <motion.div variants={{ hidden: { opacity: 0, x: -10 }, show: { opacity: 1, x: 0 }}}>
                <Link to="/events" onClick={() => setIsMobileMenuOpen(false)} className="block hover:text-white py-2 border-b border-white/5">Browse Events</Link>
              </motion.div>
              <motion.div variants={{ hidden: { opacity: 0, x: -10 }, show: { opacity: 1, x: 0 }}}>
                <button onClick={() => handleNavClick("events")} className="w-full text-left hover:text-white py-2 border-b border-white/5">Events</button>
              </motion.div>
              <motion.div variants={{ hidden: { opacity: 0, x: -10 }, show: { opacity: 1, x: 0 }}}>
                <button onClick={() => handleNavClick("ai-generator")} className="w-full text-left hover:text-white py-2 border-b border-white/5 flex items-center gap-2 text-primary font-bold">
                  <Sparkles className="h-4 w-4" />
                  <span>AI Idea Engine</span>
                </button>
              </motion.div>
              <motion.div variants={{ hidden: { opacity: 0, x: -10 }, show: { opacity: 1, x: 0 }}}>
                <button onClick={() => handleNavClick("about")} className="w-full text-left hover:text-white py-2">About</button>
              </motion.div>
            </motion.nav>

            {!isAuthenticated ? (
              <motion.div 
                initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }}
                className="pt-3 grid grid-cols-2 gap-3 sm:hidden"
              >
                <Link to="/login" onClick={() => setIsMobileMenuOpen(false)} className="btn-ghost text-center text-xs uppercase py-2.5">Login</Link>
                <Link to="/register" onClick={() => setIsMobileMenuOpen(false)} className="btn-primary text-center text-xs uppercase py-2.5">Sign Up</Link>
              </motion.div>
            ) : (
              <motion.div 
                initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }}
                className="pt-3"
              >
                <button
                  onClick={goToDashboard}
                  className="w-full btn-primary py-3 text-xs flex items-center justify-center gap-2"
                >
                  <LayoutDashboard className="h-4 w-4" />
                  <span>Go to Dashboard</span>
                </button>
              </motion.div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </header>
  );
};

export default Navbar;
