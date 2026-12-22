import CopySection from './CopySection';

const GUIDE = 'https://github.com/sweeneyuk/filamentmanager/blob/main/docs/backups.md#home-copy';

/** The full copy in a folder on another drive. */
export default function SecondCopy() {
  return (
    <CopySection
      url="/api/second-copy"
      place="folder"
      title="Home copy"
      intro="A daily copy of everything on another drive at home: records, photos, timelapses and print files."
      extra={(copy) => (
        <>
          {copy.connected && copy.sameDrive && (
            <p role="note">The backup folder is on the same drive as the app, so losing that drive would lose both. Move it to another drive.</p>
          )}
          {!copy.connected && <p><a className="se-link" href={GUIDE} target="_blank" rel="noreferrer">How to set up the home copy</a></p>}
        </>
      )}
    />
  );
}
