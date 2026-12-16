import { Component } from 'react';

/** Shows a reload button instead of a blank page if rendering throws. */
export default class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="loading" role="alert">
        <p>Something went wrong: {String(this.state.error.message ?? this.state.error)}</p>
        <button type="button" className="btn" onClick={() => location.reload()}>Reload</button>
      </div>
    );
  }
}
