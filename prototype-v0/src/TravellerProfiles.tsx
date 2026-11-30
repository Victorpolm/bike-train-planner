import { useEffect, useId, useState } from "react";
import InlineHelp from "./ui/InlineHelp";
import {
  personalSettings,
  samePersonalSettings,
  validPersonalSettings,
  type PersonalSettings,
  type TravellerLibrary,
  type TravellerProfile,
} from "./travellerProfiles";

export default function TravellerProfiles({
  library,
  notice,
  onNotice,
  onLibraryChange,
  settings,
  disabled,
  onEdit,
}: {
  library: TravellerLibrary;
  notice: string;
  onNotice: (notice: string) => void;
  onLibraryChange: (next: TravellerLibrary, action: "save" | "select") => boolean;
  settings: PersonalSettings;
  disabled: boolean;
  onEdit: () => void;
}) {
  const id = useId();
  const [editing, setEditing] = useState<"new" | "rename" | "delete" | null>(null);
  const [name, setName] = useState("");
  useEffect(() => setEditing(null), [library.activeId]);
  const selected = library.profiles.find((p) => p.id === library.activeId);
  const changed = !!selected && !samePersonalSettings(selected, settings);
  function store(next: TravellerLibrary) {
    return onLibraryChange(next, "save");
  }
  function save() {
    if (!validPersonalSettings(settings)) {
      onNotice("Enter a speed from 8 to 35 km/h and a valid optional age before saving.");
      onEdit();
      return;
    }
    const profile: TravellerProfile = {
      ...personalSettings(settings),
      id: selected && editing !== "new" ? selected.id : crypto.randomUUID(),
      name: name.trim(),
    };
    if (!profile.name) return;
    const next = {
      ...library,
      activeId: profile.id,
      profiles: [...library.profiles.filter((p) => p.id !== profile.id), profile],
    };
    if (store(next)) {
      setEditing(null);
    }
  }
  return (
    <section className="traveller-profiles" aria-label="Traveller profile">
      <div className="traveller-row">
        <div className="profile-field">
          <div className="field-heading">
            <label htmlFor={`${id}-traveller`}>Traveller</label>
            <InlineHelp
              label="About saved traveller profiles"
              text="Profiles are optional, with one traveller per search. They are saved only in this browser; clearing browser data removes them. Save changes to a profile to remember them for later trips."
            />
          </div>
          <select
            id={`${id}-traveller`}
            value={library.activeId ?? ""}
            disabled={disabled}
            onChange={(e) => {
              const activeId = e.target.value || null;
              const next = { ...library, activeId };
              setEditing(null);
              onLibraryChange(next, "select");
            }}
          >
            <option value="">Guest · no profile</option>
            {library.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setEditing("new");
            setName("");
          }}
        >
          Add profile
        </button>
      </div>
      <div className="profile-actions">
        {selected && (
          <>
            <button
              type="button"
              disabled={disabled || !changed}
              onClick={() => {
                if (!validPersonalSettings(settings)) {
                  onEdit();
                  onNotice("Check your speed and optional age before saving.");
                  return;
                }
                store({
                  ...library,
                  profiles: library.profiles.map((p) =>
                    p.id === selected.id ? { ...p, ...personalSettings(settings) } : p,
                  ),
                });
              }}
            >
              Save to profile
            </button>
            {changed && (
              <InlineHelp
                label="About unsaved profile changes"
                text="These settings have changed for this trip. Save to profile to remember them."
              />
            )}
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setEditing("rename");
                setName(selected.name);
              }}
            >
              Rename
            </button>
            <button type="button" disabled={disabled} onClick={() => setEditing("delete")}>
              Delete
            </button>
          </>
        )}
      </div>
      {(editing === "new" || editing === "rename") && (
        <div className="profile-editor">
          <div className="profile-field">
            <div className="field-heading">
              <label htmlFor={`${id}-name`}>
                {editing === "new" ? "New profile name" : "Profile name"}
              </label>
              <InlineHelp
                label="About naming this profile"
                text={
                  editing === "new"
                    ? "Saves the fare, age and riding settings shown below."
                    : "Renames the saved profile; trip overrides stay separate."
                }
              />
            </div>
            <input
              id={`${id}-name`}
              autoFocus
              value={name}
              maxLength={60}
              disabled={disabled}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                if (!disabled && name.trim())
                  e.currentTarget
                    .closest(".profile-editor")
                    ?.querySelector<HTMLButtonElement>(".profile-actions button")
                    ?.click();
              }}
            />
          </div>
          <div className="profile-actions">
            <button
              type="button"
              disabled={disabled || !name.trim()}
              onClick={() => {
                if (editing === "rename" && selected) {
                  if (
                    store({
                      ...library,
                      profiles: library.profiles.map((p) =>
                        p.id === selected.id ? { ...p, name: name.trim() } : p,
                      ),
                    })
                  )
                    setEditing(null);
                } else save();
              }}
            >
              {editing === "new" ? "Create profile" : "Save name"}
            </button>
            <button type="button" disabled={disabled} onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {editing === "delete" && selected && (
        <div className="profile-editor">
          <p>Delete “{selected.name}” from this device?</p>
          <div className="profile-actions">
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                if (
                  store({
                    ...library,
                    activeId: null,
                    profiles: library.profiles.filter((p) => p.id !== selected.id),
                  })
                ) {
                  setEditing(null);
                }
              }}
            >
              Delete profile
            </button>
            <button type="button" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {notice && (
        <p className="profile-status" role="status">
          {notice}
        </p>
      )}
    </section>
  );
}
