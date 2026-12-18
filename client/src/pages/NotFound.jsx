import { Link } from 'react-router-dom';

export default function NotFound() {
  return (
    <div className="card empty">
      <h1>Page not found</h1>
      <p>The page you asked for does not exist or was moved.</p>
      <Link className="btn" to="/campaigns">Go to campaigns</Link>
    </div>
  );
}
