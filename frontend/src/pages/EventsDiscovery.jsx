import React, { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import api from "../services/api";
import Navbar from "../components/layout/Navbar";
import {
  Search, Calendar, MapPin, Link as LinkIcon, Tag, ChevronLeft, ChevronRight,
  Filter, Navigation, Map, Grid, Sparkles, Sliders, Globe, LocateFixed, Check
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { toast } from "react-hot-toast";

const RADIUS_OPTIONS = [10, 25, 50, 100, 250];
const SORT_OPTIONS = [
  { value: "distance", label: "Nearest first" },
  { value: "event-start", label: "Starting soon" },
  { value: "registration-close", label: "Registration closing soon" },
];

const EventsDiscovery = () => {
  const [events, setEvents] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [category, setCategory] = useState("All");
  const [status, setStatus] = useState("All");

  // Geolocation States
  const [viewMode, setViewMode] = useState("grid"); // "grid" | "nearby" | "map"
  const [userCoords, setUserCoords] = useState(null); // { lat, lng }
  const [radiusKm, setRadiusKm] = useState(50);
  const [sort, setSort] = useState("distance");
  const [locationName, setLocationName] = useState("");
  const [isLocating, setIsLocating] = useState(false);
  const [selectedMapEvent, setSelectedMapEvent] = useState(null);

  const categories = ["All", "Hackathon", "Seminar", "Conference", "Workshop", "Competition", "Other"];
  const statuses = ["All", "Published", "Ongoing", "Completed"];
  const limit = 6;

  useEffect(() => {
    if (viewMode === "nearby" && userCoords) {
      fetchNearbyEvents();
    } else {
      fetchEvents();
    }
  }, [page, category, status, search, viewMode, userCoords, radiusKm, sort]);

  const fetchEvents = async () => {
    setIsLoading(true);
    try {
      const params = { page, limit };
      if (category !== "All") params.category = category.toLowerCase();
      params.status = status.toLowerCase();
      if (search) params.search = search;

      const res = await api.get("/events", { params });
      if (res.data?.success) {
        setEvents(res.data.events || []);
        if (res.data.totalPages) {
          setTotalPages(res.data.totalPages);
        } else if (res.data.count) {
          setTotalPages(Math.ceil(res.data.count / limit));
        } else {
          setTotalPages(1);
        }
      }
    } catch (error) {
      console.error("Failed to fetch events:", error);
    } finally {
      setIsLoading(false);
    }
  };

  const fetchNearbyEvents = async () => {
    setIsLoading(true);
    try {
      const params = {
        lat: userCoords.lat,
        lng: userCoords.lng,
        radius: radiusKm,
        sort,
      };
      if (category !== "All") params.category = category.toLowerCase();
      params.status = status.toLowerCase();
      if (search) params.search = search;

      const res = await api.get("/events/nearby", { params });
      if (res.data?.success) {
        setEvents(res.data.events || []);
        setTotalPages(1);
      }
    } catch (error) {
      toast.error("Failed to find nearby events.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleGetLocation = () => {
    if (!navigator.geolocation) {
      toast.error("Geolocation is not supported by your browser.");
      return;
    }

    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
        };
        setUserCoords(coords);
        setLocationName("Your Device Location");
        setViewMode("nearby");
        setIsLocating(false);
        toast.success("Found your location! Loading nearby hackathons.");
      },
      (err) => {
        setIsLocating(false);
        toast.error("Location permission denied. You can still search by city or zip code.");
      },
      { timeout: 10000 }
    );
  };

  const handleSearch = (e) => {
    e.preventDefault();
    setPage(1);
    setSearch(searchInput);
  };

  const formatDate = (dateString) => {
    if (!dateString) return "TBD";
    const options = { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" };
    return new Date(dateString).toLocaleDateString(undefined, options);
  };

  return (
    <div className="min-h-screen bg-dashboard text-text-primary font-sans selection:bg-primary/30 pt-16">
      <Navbar />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-8 md:py-12 space-y-8">
        
        {/* Header Section with Mode Toggles */}
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="text-[10px] uppercase font-black px-2.5 py-0.5 rounded-md bg-primary/20 text-primary border border-primary/30 flex items-center gap-1">
                <Navigation className="h-3 w-3" /> Geolocation Discovery Engine
              </span>
            </div>
            <h1 className="text-3xl md:text-4xl font-heading font-extrabold text-white">
              Discover <span className="text-primary">Events</span>
            </h1>
            <p className="text-text-secondary text-xs sm:text-sm mt-1">
              Explore global hackathons or find physical tech cohorts within driving distance.
            </p>
          </div>

          {/* View Mode Switcher */}
          <div className="flex items-center gap-2 bg-slate-900 border border-white/10 p-1.5 rounded-2xl">
            <button
              onClick={() => setViewMode("grid")}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all ${
                viewMode === "grid" ? "bg-primary text-white shadow-md shadow-primary/20" : "text-slate-400 hover:text-white"
              }`}
            >
              <Grid className="h-3.5 w-3.5" />
              <span>All Events</span>
            </button>

            <button
              onClick={handleGetLocation}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all ${
                viewMode === "nearby" ? "bg-secondary text-white shadow-md shadow-secondary/20" : "text-slate-400 hover:text-white"
              }`}
            >
              <LocateFixed className="h-3.5 w-3.5" />
              <span>{isLocating ? "Locating..." : "Near Me"}</span>
            </button>

            <button
              onClick={() => setViewMode("map")}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all ${
                viewMode === "map" ? "bg-emerald-500 text-white shadow-md shadow-emerald-500/20" : "text-slate-400 hover:text-white"
              }`}
            >
              <Map className="h-3.5 w-3.5" />
              <span>Map View</span>
            </button>
          </div>
        </div>

        {/* GEOLOCATION RADIUS CONTROLS (When in Nearby Mode) */}
        {viewMode === "nearby" && (
          <div className="glass-card border border-secondary/30 p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-secondary/10 via-slate-900 to-slate-950 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-secondary/20 text-secondary flex items-center justify-center font-bold">
                📍
              </div>
              <div>
                <h4 className="text-xs font-bold text-white">Events within {radiusKm} km radius</h4>
                <p className="text-[11px] text-slate-400">{locationName || "Based on your GPS coordinates"}</p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <label htmlFor="nearby-sort" className="text-[10px] font-bold uppercase text-slate-400 mr-1">
                Sort by:
              </label>
              <select
                id="nearby-sort"
                value={sort}
                onChange={(e) => setSort(e.target.value)}
                className="px-2.5 py-1 rounded-xl text-xs font-bold bg-slate-950 border border-white/10 text-slate-200 focus:outline-none focus:ring-1 focus:ring-secondary"
              >
                {SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <span className="text-[10px] font-bold uppercase text-slate-400 ml-2 mr-1">Radius:</span>
              {RADIUS_OPTIONS.map((r) => (
                <button
                  key={r}
                  onClick={() => setRadiusKm(r)}
                  className={`px-2.5 py-1 rounded-xl text-xs font-bold transition-all ${
                    radiusKm === r
                      ? "bg-secondary text-white shadow-sm"
                      : "bg-slate-950 border border-white/10 text-slate-400 hover:text-white"
                  }`}
                >
                  {r} km
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Filters and Search Bar */}
        <div className="glass-card rounded-2xl p-5 border border-white/10 flex flex-col lg:flex-row gap-4 justify-between items-start lg:items-center">
          
          <form onSubmit={handleSearch} className="w-full lg:w-80 relative group">
            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
              <Search className="h-4 w-4 text-text-secondary group-focus-within:text-primary transition-colors" />
            </div>
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              className="w-full bg-slate-950 border border-white/10 rounded-xl py-2 pl-9 pr-4 text-xs text-white placeholder-text-secondary focus:outline-none focus:ring-1 focus:ring-primary transition-all"
              placeholder="Search by event title, tags, city..."
            />
          </form>

          {/* Category Chips */}
          <div className="flex items-center gap-1.5 overflow-x-auto max-w-full pb-1 scrollbar-none">
            {categories.map((c) => (
              <button
                key={c}
                onClick={() => {
                  setCategory(c);
                  setPage(1);
                }}
                className={`px-3 py-1 rounded-full text-xs font-bold whitespace-nowrap transition-all ${
                  category === c
                    ? "bg-primary text-white shadow-md shadow-primary/20"
                    : "bg-white/[0.03] text-text-secondary border border-white/10 hover:bg-white/[0.08]"
                }`}
              >
                {c}
              </button>
            ))}
          </div>

          {/* Status Chips */}
          <div className="flex items-center gap-1.5 overflow-x-auto max-w-full pb-1 scrollbar-none">
            {statuses.map((s) => (
              <button
                key={s}
                onClick={() => {
                  setStatus(s);
                  setPage(1);
                }}
                className={`px-3 py-1 rounded-full text-xs font-bold whitespace-nowrap transition-all ${
                  status === s
                    ? "bg-white/15 text-white border border-white/30"
                    : "bg-transparent text-text-secondary border border-white/10 hover:bg-white/[0.05]"
                }`}
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        {/* MAP VIEW CANVAS (Interactive Visual Coordinates) */}
        {viewMode === "map" && (
          <div className="glass-card border border-emerald-500/30 rounded-3xl p-6 bg-slate-950 relative overflow-hidden space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-2">
                <Map className="h-4 w-4 text-emerald-400" />
                <span>Geographic Event Distribution Map</span>
              </h3>
              <span className="text-[10px] text-slate-400 font-mono">
                {events.length} Hackathons mapped
              </span>
            </div>

            {/* Futuristic Vector Map Simulator */}
            <div className="relative w-full h-[380px] bg-slate-900/90 rounded-2xl border border-white/10 overflow-hidden flex items-center justify-center">
              {/* Grid lines background */}
              <div className="absolute inset-0 bg-[radial-gradient(#10b981_1px,transparent_1px)] [background-size:24px_24px] opacity-20 pointer-events-none" />

              {/* Event Pins on Map */}
              {events.map((ev, idx) => {
                // Generate deterministic position coordinates from hash/index
                const posX = 15 + ((idx * 27 + (ev.title?.charCodeAt(0) || 10) * 3) % 70);
                const posY = 20 + ((idx * 33 + (ev.title?.charCodeAt(1) || 20) * 4) % 60);

                return (
                  <button
                    key={ev._id}
                    onClick={() => setSelectedMapEvent(ev)}
                    style={{ left: `${posX}%`, top: `${posY}%` }}
                    className="absolute -translate-x-1/2 -translate-y-1/2 group transition-transform hover:scale-125 z-10"
                  >
                    <div className="relative flex items-center justify-center">
                      <span className="animate-ping absolute inline-flex h-6 w-6 rounded-full bg-emerald-400 opacity-40" />
                      <div className="w-7 h-7 rounded-full bg-emerald-500 text-slate-950 font-black text-[10px] flex items-center justify-center border-2 border-white shadow-lg">
                        📍
                      </div>
                    </div>
                    <span className="absolute left-1/2 -translate-x-1/2 top-8 px-2 py-0.5 rounded bg-slate-950/90 border border-white/10 text-[9px] font-bold text-white whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity shadow-lg">
                      {ev.title}
                    </span>
                  </button>
                );
              })}

              {/* User location pin */}
              {userCoords && (
                <div
                  style={{ left: "50%", top: "50%" }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 z-20 flex flex-col items-center"
                >
                  <div className="w-8 h-8 rounded-full bg-primary/30 border-2 border-primary animate-pulse flex items-center justify-center">
                    <div className="w-3 h-3 rounded-full bg-primary" />
                  </div>
                  <span className="text-[9px] font-black text-primary bg-slate-950 px-1.5 rounded mt-1">YOU</span>
                </div>
              )}
            </div>

            {/* Selected Map Event Preview */}
            {selectedMapEvent && (
              <div className="glass-card border border-emerald-500/30 p-4 rounded-2xl bg-slate-900/90 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 animate-in fade-in">
                <div>
                  <span className="text-[9px] font-bold uppercase text-emerald-400">{selectedMapEvent.category}</span>
                  <h4 className="text-sm font-bold text-white">{selectedMapEvent.title}</h4>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Location: {selectedMapEvent.location || "Virtual / Hybrid"}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setSelectedMapEvent(null)}
                    className="px-3 py-1.5 rounded-xl border border-white/10 text-xs font-bold text-slate-400"
                  >
                    Close
                  </button>
                  <Link
                    to={`/events/${selectedMapEvent._id}`}
                    className="btn-primary px-4 py-1.5 text-xs font-bold"
                  >
                    View Details &rarr;
                  </Link>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Events Grid Stream */}
        {isLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="glass-card rounded-2xl overflow-hidden animate-pulse">
                <div className="h-44 bg-white/5 w-full" />
                <div className="p-5 space-y-3">
                  <div className="h-4 bg-white/5 rounded w-3/4" />
                  <div className="h-3 bg-white/5 rounded w-1/2" />
                </div>
              </div>
            ))}
          </div>
        ) : events.length === 0 ? (
          <div className="text-center py-20 border border-dashed border-white/10 rounded-2xl bg-white/[0.01]">
            <MapPin className="h-12 w-12 text-slate-600 mx-auto mb-3" />
            <h3 className="text-base font-bold text-white">No Events Found</h3>
            <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
              {viewMode === "nearby"
                ? `No events found within ${radiusKm}km of your location. Try expanding the radius slider.`
                : "No events match the selected filters or keyword."}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {events.map((event) => (
              <motion.div
                key={event._id}
                initial={{ opacity: 0, y: 15 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3 }}
                className="glass-card rounded-2xl overflow-hidden flex flex-col border border-white/10 hover:border-primary/30 transition-all group hover:-translate-y-1 hover:shadow-xl hover:shadow-primary/5"
              >
                {/* Banner */}
                <div className="h-44 relative overflow-hidden bg-gradient-to-br from-slate-900 to-slate-950">
                  {event.bannerUrl ? (
                    <img
                      src={event.bannerUrl}
                      alt={event.title}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                    />
                  ) : (
                    <div className="w-full h-full bg-gradient-to-br from-primary/20 to-secondary/20 flex items-center justify-center">
                      <Tag className="w-12 h-12 text-primary/40" />
                    </div>
                  )}

                  {/* Badges Top Bar */}
                  <div className="absolute top-3 left-3 right-3 flex justify-between items-center">
                    <span className="px-2.5 py-0.5 text-[9px] font-black uppercase tracking-wider rounded-md backdrop-blur-md bg-slate-900/80 border border-white/10 text-white shadow-lg">
                      {event.status || "Published"}
                    </span>

                    {/* Geolocation Distance Badge */}
                    {event.distanceKm !== undefined && event.distanceKm !== null && (
                      <span className="px-2.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider rounded-md backdrop-blur-md bg-emerald-500/90 text-slate-950 shadow-lg flex items-center gap-1 font-mono">
                        <MapPin className="h-3 w-3" />
                        <span>{event.distanceKm === 0 ? "Virtual" : `${event.distanceKm} km`}</span>
                      </span>
                    )}
                  </div>
                </div>

                <div className="p-5 flex flex-col flex-1 justify-between space-y-4">
                  <div>
                    <div className="flex gap-2 mb-2">
                      <span className="px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider rounded bg-primary/10 text-primary border border-primary/20">
                        {event.category}
                      </span>
                      <span className="px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider rounded bg-white/5 text-text-secondary border border-white/10">
                        {event.eventType}
                      </span>
                    </div>

                    <h3 className="text-base font-bold text-white line-clamp-1 group-hover:text-primary transition-colors">
                      {event.title}
                    </h3>
                    <p className="text-xs text-slate-400 line-clamp-2 mt-1 leading-relaxed">{event.description}</p>
                  </div>

                  <div className="space-y-2 pt-3 border-t border-white/5 text-xs text-text-secondary">
                    <div className="flex items-center gap-2">
                      <Calendar className="w-3.5 h-3.5 shrink-0 text-primary/70" />
                      <span className="font-mono">{formatDate(event.eventStart)}</span>
                    </div>

                    <div className="flex items-center gap-2">
                      {event.eventType === "virtual" ? (
                        <LinkIcon className="w-3.5 h-3.5 shrink-0 text-secondary" />
                      ) : (
                        <MapPin className="w-3.5 h-3.5 shrink-0 text-secondary" />
                      )}
                      <span className="truncate">
                        {event.eventType === "virtual" ? "Virtual Cohort" : event.location || "TBA"}
                      </span>
                    </div>
                  </div>

                  <Link
                    to={`/events/${event._id}`}
                    className="w-full btn-primary py-2.5 text-xs font-bold flex items-center justify-center gap-2 group-hover:shadow-lg group-hover:shadow-primary/20"
                  >
                    <span>View Event Workspace</span>
                  </Link>
                </div>
              </motion.div>
            ))}
          </div>
        )}

      </main>
    </div>
  );
};

export default EventsDiscovery;
